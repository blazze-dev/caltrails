package com.reductivist.switchback;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Bundle;
import android.webkit.WebView;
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
        connectivity = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        setOnline(connectivity.getActiveNetwork() != null);
        connectivity.registerDefaultNetworkCallback(networkCallback);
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
