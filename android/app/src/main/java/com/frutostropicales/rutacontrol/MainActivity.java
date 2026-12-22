package com.frutostropicales.rutacontrol;

import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;

import androidx.core.splashscreen.SplashScreen;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    /** Si la página tarda demasiado (mala señal), se quita la pantalla de inicio igual. */
    private static final long MAX_SPLASH_MS = 8000;
    /** Margen para que la página pinte su primera pantalla antes de mostrarla. */
    private static final long PAINT_MARGIN_MS = 250;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private volatile boolean contentReady = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // La pantalla verde con el ícono se mantiene hasta que la web esté lista,
        // así no se ve la ventana en blanco mientras carga la página.
        SplashScreen splashScreen = SplashScreen.installSplashScreen(this);
        splashScreen.setKeepOnScreenCondition(() -> !contentReady);

        registerPlugin(NativeLocationPlugin.class);
        registerPlugin(AppUpdatePlugin.class);
        super.onCreate(savedInstanceState);

        if (bridge != null) {
            bridge.addWebViewListener(new WebViewListener() {
                @Override
                public void onPageLoaded(WebView webView) {
                    handler.postDelayed(MainActivity.this::markContentReady, PAINT_MARGIN_MS);
                }
            });
        }
        handler.postDelayed(this::markContentReady, MAX_SPLASH_MS);
    }

    private void markContentReady() {
        contentReady = true;
    }
}
