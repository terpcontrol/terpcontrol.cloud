import Toybox.Graphics;
import Toybox.WatchUi;
import Toybox.Lang;

// Shown instead of the pages while the widget has no API token, or the one it
// has is refused. Start opens the sign-in on the phone; while it is going on
// the page says where to continue.
class TerpControlSignInView extends WatchUi.View {
    // :missing, :revoked or :invalidSetting as the API reported it, then
    // :waiting, :exchanging, :failed or :denied as the sign-in goes on.
    private var _state as Symbol;

    function initialize(state as Symbol) {
        View.initialize();
        _state = state;
    }

    function onLayout(dc as Dc) as Void {
    }

    function onUpdate(dc as Dc) as Void {
        View.onUpdate(dc);
        dc.clear();
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);

        var centerX = dc.getWidth() / 2;
        var centerY = dc.getHeight() / 2;
        var offset = dc.getHeight() / 5;

        // Wrapped, because a sentence in a readable font is wider than a
        // round screen. The longer ones (access revoked) do not fit two lines
        // of FONT_TINY on every watch, so they take the smaller font rather
        // than lose their end.
        var text = WatchUi.loadResource(messageId()) as String;
        var width = dc.getWidth() * 4 / 5;
        var height = offset * 8 / 5;
        var font = Graphics.FONT_TINY;
        var message = Graphics.fitTextToArea(text, font, width, height, false);
        if (message == null) {
            font = Graphics.FONT_XTINY;
            message = Graphics.fitTextToArea(text, font, width, height, true);
        }
        var hintId = hintIdOrNull();
        var hint = hintId != null ? (WatchUi.loadResource(hintId) as String) : "";

        dc.drawText(centerX, centerY - offset, Graphics.FONT_XTINY, "Terp Control", Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
        dc.drawText(centerX, centerY, font, message, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
        dc.drawText(centerX, centerY + offset, Graphics.FONT_XTINY, hint, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    function onDeviceResolved(device as Dictionary) as Void {
    }

    // Values and errors of the pages land here only if a load was still on its
    // way when the page was replaced; this page has nothing to show for them.
    function onError(error as String) as Void {
    }

    function getState() as Symbol {
        return _state;
    }

    // A token pasted into the settings is not something the sign-in can
    // replace - it wins over the one the sign-in stores.
    function canSignIn() as Boolean {
        return _state != :invalidSetting && _state != :exchanging;
    }

    function setState(state as Symbol) as Void {
        _state = state;
        WatchUi.requestUpdate();
    }

    private function messageId() as ResourceId {
        switch (_state) {
            case :revoked:
                return Rez.Strings.SignInRevoked;
            case :invalidSetting:
                return Rez.Strings.ApiTokenInvalid;
            case :waiting:
                return Rez.Strings.SignInWaiting;
            case :exchanging:
                return Rez.Strings.SignInExchanging;
            case :failed:
                return Rez.Strings.SignInFailed;
            case :denied:
                return Rez.Strings.SignInDenied;
            default:
                return Rez.Strings.SignInNeeded;
        }
    }

    private function hintIdOrNull() as ResourceId? {
        switch (_state) {
            case :invalidSetting:
                return Rez.Strings.ApiTokenInvalidHint;
            case :exchanging:
                return null;
            case :missing:
            case :revoked:
                return Rez.Strings.SignInHintStart;
            default:
                // Waiting, failed or declined: the phone's page may have been
                // closed, so starting over is always offered.
                return Rez.Strings.SignInHintRetry;
        }
    }
}
