package com.attozero.regiamusiche;

import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import org.json.JSONObject;

@CapacitorPlugin(name = "AtzPathProbe")
public final class AtzPathProbePlugin extends Plugin {
    private interface PathOperation {
        void run(String path);
    }

    @PluginMethod
    public void inspectFile(PluginCall call) {
        withLocalPath(call, path -> {
            AtzNativePathProbe.Inspection inspection = AtzNativePathProbe.inspectFile(path);
            JSObject result = new JSObject();
            result.put("status", inspection.status);
            if (inspection.canonicalPath != null) result.put("canonicalPath", inspection.canonicalPath);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void canonicalDirectory(PluginCall call) {
        withLocalPath(call, path -> {
            try {
                String canonicalPath = AtzNativePathProbe.canonicalDirectory(path);
                JSObject result = new JSObject();
                result.put("canonicalPath", canonicalPath != null ? canonicalPath : JSONObject.NULL);
                call.resolve(result);
            } catch (IOException error) {
                call.reject("Unable to inspect directory", error);
            }
        });
    }

    @PluginMethod
    public void checkReadability(PluginCall call) {
        withLocalPath(call, path -> {
            JSObject result = new JSObject();
            result.put("readability", AtzNativePathProbe.checkReadability(path));
            call.resolve(result);
        });
    }

    private void withLocalPath(PluginCall call, PathOperation operation) {
        String path = call.getString("path");
        if (path == null || !path.startsWith("/") || path.startsWith("//")
                || path.indexOf('\0') >= 0 || path.matches("(?s).*/\\.{1,2}(?:/.*)?")) {
            call.reject("Expected a local Android absolute path");
            return;
        }
        getBridge().executeOnMainThread(() -> {
            String pageUrl = getBridge().getWebView().getUrl();
            Uri local = Uri.parse(getBridge().getLocalUrl());
            Uri page = Uri.parse(pageUrl == null ? "" : pageUrl);
            String pagePath = page.getPath();
            if (!local.getScheme().equals(page.getScheme()) || !local.getAuthority().equals(page.getAuthority())
                    || !(pagePath == null || pagePath.isEmpty() || "/".equals(pagePath) || "/index.html".equals(pagePath))) {
                call.reject("Untrusted ATZ probe page");
                return;
            }
            getBridge().execute(() -> operation.run(path));
        });
    }
}
