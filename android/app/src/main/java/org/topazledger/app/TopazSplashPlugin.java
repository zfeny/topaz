package org.topazledger.app;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "TopazSplash")
public class TopazSplashPlugin extends Plugin {

    @PluginMethod
    public void hide(PluginCall call) {
        if (getActivity() instanceof MainActivity main) {
            main.markWebReady();
        }
        call.resolve();
    }
}
