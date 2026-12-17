import Toybox.Application;
import Toybox.Application.Storage;
import Toybox.Lang;
import Toybox.WatchUi;

class TerpControlApp extends Application.AppBase {
    // The app's input delegate, told when the settings change. Null in the
    // glance, which reads them anew at every start.
    private var _delegate as TerpControlViewDelegate?;

    function initialize() {
        AppBase.initialize();
    }

    // onStart() is called on application start up
    function onStart(state as Dictionary?) as Void {
    }

    // onStop() is called when your application is exiting
    function onStop(state as Dictionary?) as Void {
    }

    // Return the initial view of your application here
    function getInitialView() as [Views] or [Views, InputDelegates] {
        // What widgets before the API token kept: a session token, its expiry
        // and the login it belonged to. Nothing reads them any more.
        Storage.deleteValue("token");
        Storage.deleteValue("imageToken");
        Storage.deleteValue("tokenValidUntil");
        Storage.deleteValue("tokenUsername");
        Storage.deleteValue("devicesUsername");

        var instance = TerpControlViewDelegate.createInstance();
        _delegate = instance[1];
        return instance;
    }

    // A token pasted into the settings, or removed from them, takes effect
    // without restarting the widget.
    function onSettingsChanged() as Void {
        var delegate = _delegate;
        if (delegate != null) {
            delegate.onSettingsChanged();
        }
    }

    function getGlanceView() as [GlanceView] or [GlanceView, GlanceViewDelegate] or Null {
        return [new TerpControlGlanceView()];
    }

}

function getApp() as TerpControlApp {
    return Application.getApp() as TerpControlApp;
}
