package com.attozero.regiamusiche;

import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(AtzPathProbePlugin.class);
        if (getPackageName().endsWith(".pdfprototype")) {
            registerPlugin(PdfPrototypePlugin.class);
        }
        super.onCreate(savedInstanceState);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            private boolean checking;

            @Override
            public void handleOnBackPressed() {
                if (checking) return;
                if (getBridge() == null) {
                    fallThrough();
                    return;
                }
                checking = true;
                getBridge().getWebView().evaluateJavascript(
                    "window.dispatchEvent(new Event('attozero:android-back', { cancelable: true }))",
                    handled -> {
                        checking = false;
                        if (!"false".equals(handled)) fallThrough();
                    }
                );
            }

            private void fallThrough() {
                setEnabled(false);
                try {
                    getOnBackPressedDispatcher().onBackPressed();
                } finally {
                    setEnabled(true);
                }
            }
        });
    }
}
