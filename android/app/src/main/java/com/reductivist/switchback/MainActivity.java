package com.reductivist.switchback;

import android.content.Context;
import android.content.res.Configuration;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private ConnectivityManager connectivity;
    private volatile Network current;

    // The WebView never learns about airplane mode by itself: navigator.onLine stays true and no
    // offline event fires (measured on the Pixel, 2026-11-29). Android's default network tells it,
    // so the page can tell "offline" from "the service did not answer".
    private final ConnectivityManager.NetworkCallback networkCallback = new ConnectivityManager.NetworkCallback() {
        @Override
        public void onAvailable(Network network) {
            current = network;
            setOnline(true);
        }

        @Override
        public void onLost(Network network) {
            if (network.equals(current)) {
                current = null;
                setOnline(false);
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Asks Android to create the app's own external files folder before the page loads.
        // A folder made by adb instead is owned by the shell user, and the app cannot read it.
        getExternalFilesDir("packs");
        super.onCreate(savedInstanceState);
        // System Back walks the page's history, where each sheet and layer has an entry. At the
        // root it sends the app to the background and keeps the activity, so a hike keeps drawing.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView web = getBridge() == null ? null : getBridge().getWebView();
                if (web == null) moveTaskToBack(true);
                // Asked of the page, not canGoBack(): Chromium skips entries pushed without a tap
                // (a guarded sheet, a reopened answer). Every layer's entry has a state.
                else web.evaluateJavascript("history.state !== null && (history.back(), true)", done -> {
                    if (!"true".equals(done)) moveTaskToBack(true);
                });
            }
        });
        connectivity = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        setOnline(connectivity.getActiveNetwork() != null);
        connectivity.registerDefaultNetworkCallback(networkCallback);
    }

    // The manifest keeps the activity through a font size change, so the WebView has to be told,
    // or the new size waits for a cold start. The resize makes the page check its big-text layout.
    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        WebView web = getBridge() == null ? null : getBridge().getWebView();
        if (web == null) return;
        web.getSettings().setTextZoom(Math.round(config.fontScale * 100));
        web.evaluateJavascript("dispatchEvent(new Event('resize'))", null);
    }

    @Override
    public void onDestroy() {
        if (connectivity != null) connectivity.unregisterNetworkCallback(networkCallback);
        super.onDestroy();
    }

    private void setOnline(boolean online) {
        runOnUiThread(() -> {
            if (getBridge() == null) return;
            WebView web = getBridge().getWebView();
            if (web != null) web.setNetworkAvailable(online);
        });
    }
}
