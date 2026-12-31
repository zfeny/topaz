package org.topazledger.app;

import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.SystemBarStyle;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.splashscreen.SplashScreenViewProvider;
import androidx.core.view.ViewCompat;
import com.getcapacitor.BridgeActivity;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends BridgeActivity {

    private static final long SPLASH_FALLBACK_MS = 1200L;

    private final AtomicBoolean webReady = new AtomicBoolean(false);
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Runnable splashFallback = () -> webReady.set(true);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen splashScreen = SplashScreen.installSplashScreen(this);
        splashScreen.setKeepOnScreenCondition(() -> !webReady.get());
        splashScreen.setOnExitAnimationListener(SplashScreenViewProvider::remove);
        mainHandler.postDelayed(splashFallback, SPLASH_FALLBACK_MS);

        registerPlugin(TopazSplashPlugin.class);

        super.onCreate(savedInstanceState);

        EdgeToEdge.enable(
            this,
            SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
            SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
        );
        ViewCompat.requestApplyInsets(getWindow().getDecorView());

        getOnBackPressedDispatcher()
            .addCallback(
                this,
                new OnBackPressedCallback(true) {
                    @Override
                    public void handleOnBackPressed() {
                        WebView webView = bridge != null ? bridge.getWebView() : null;
                        if (webView == null) {
                            moveTaskToBack(true);
                            return;
                        }
                        webView.evaluateJavascript(
                            "(function(){try{return window.__topazBack?window.__topazBack():'exit';}catch(e){return 'exit';}})()",
                            result -> {
                                if (!"\"handled\"".equals(result)) {
                                    moveTaskToBack(true);
                                }
                            }
                        );
                    }
                }
            );
    }

    public void markWebReady() {
        mainHandler.post(() -> {
            mainHandler.removeCallbacks(splashFallback);
            webReady.set(true);
        });
    }

    @Override
    public void onDestroy() {
        mainHandler.removeCallbacks(splashFallback);
        super.onDestroy();
    }
}
