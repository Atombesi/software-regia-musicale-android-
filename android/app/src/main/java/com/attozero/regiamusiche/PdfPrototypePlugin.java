package com.attozero.regiamusiche;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.webkit.WebView;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;

@CapacitorPlugin(name = "PdfPrototype")
public class PdfPrototypePlugin extends Plugin {
    @PluginMethod
    public void webViewVersion(PluginCall call) {
        JSObject result = new JSObject();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PackageInfo provider = WebView.getCurrentWebViewPackage();
            if (provider != null) {
                result.put("provider", provider.packageName);
                result.put("version", provider.versionName);
            }
        }
        call.resolve(result);
    }

    @PluginMethod
    public void selectPdf(PluginCall call) {
        selectDocument(call, "application/pdf");
    }

    @PluginMethod
    public void selectAnnotations(PluginCall call) {
        // Some local providers register .json files as plain text or octet-stream.
        selectDocument(call, "*/*");
    }

    private void selectDocument(PluginCall call, String mimeType) {
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        picker.setType(mimeType);
        picker.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        startActivityForResult(call, picker, "documentSelected");
    }

    @ActivityCallback
    private void documentSelected(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        Uri uri = data == null ? null : data.getData();
        JSObject selection = new JSObject();
        if (result.getResultCode() == Activity.RESULT_OK && uri != null) {
            selection.put("uri", uri.toString());
            try (Cursor cursor = getContext().getContentResolver().query(
                    uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) {
                    selection.put("name", cursor.getString(0));
                }
            } catch (RuntimeException ignored) {
                // A provider can supply the document without exposing its display name.
            }
        }
        call.resolve(selection);
    }

    @PluginMethod
    public void findAnnotations(PluginCall call) {
        JSObject result = new JSObject();
        result.put("status", "inaccessible");
        String selectedUri = call.getString("uri");
        if (selectedUri == null) {
            call.resolve(result);
            return;
        }
        try {
            File pdf = physicalDocument(Uri.parse(selectedUri));
            // A document grant can authorize reading that file only. Verify separately
            // that the app can browse its exact directory and open the sibling.
            if (pdf != null) {
                File folder = pdf.getParentFile();
                String expected = pdf.getName() + ".annotazioni.json";
                String[] matches = folder == null ? null : folder.list((dir, name) -> name.equals(expected));
                if (matches != null && matches.length == 0) {
                    result.put("status", "missing");
                } else if (matches != null) {
                    File sidecar = new File(folder, expected);
                    if (sidecar.isFile() && sidecar.equals(sidecar.getCanonicalFile())) {
                        try (FileInputStream ignored = new FileInputStream(sidecar)) {
                            result.put("uri", Uri.fromFile(sidecar).toString());
                            result.put("status", "found");
                        }
                    }
                }
            }
        } catch (RuntimeException | IOException ignored) {
            // Scoped storage or another provider may permit only an explicit selection.
        }
        call.resolve(result);
    }

    private File physicalDocument(Uri uri) throws IOException {
        if ("file".equals(uri.getScheme()) && uri.getPath() != null) {
            return new File(uri.getPath()).getCanonicalFile();
        }
        if (!DocumentsContract.isDocumentUri(getContext(), uri)) return null;

        String authority = uri.getAuthority();
        String id = DocumentsContract.getDocumentId(uri);
        if ("com.android.externalstorage.documents".equals(authority) && id.startsWith("primary:")) {
            File root = Environment.getExternalStorageDirectory().getCanonicalFile();
            File file = new File(root, id.substring("primary:".length())).getCanonicalFile();
            return file.getPath().startsWith(root.getPath() + File.separator) ? file : null;
        }
        if ("com.android.providers.downloads.documents".equals(authority) && id.startsWith("raw:/")) {
            return new File(id.substring(4)).getCanonicalFile();
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            Uri media = MediaStore.getMediaUri(getContext(), uri);
            if (media != null) {
                try (Cursor cursor = getContext().getContentResolver().query(
                        media, new String[]{MediaStore.MediaColumns.DATA}, null, null, null)) {
                    if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) {
                        return new File(cursor.getString(0)).getCanonicalFile();
                    }
                }
            }
        }
        return null;
    }
}
