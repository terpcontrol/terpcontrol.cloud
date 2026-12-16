import Toybox.Authentication;
import Toybox.Communications;
import Toybox.Lang;
import Toybox.Math;
import Toybox.System;
import Toybox.Time;
import Toybox.Application.Properties;
import Toybox.Application.Storage;

// Gets the widget an API token without anybody typing a password on a watch or
// into the phone's app settings: an OAuth authorization code flow that the
// Connect IQ app on the phone runs in a web view of the Terp Control web app.
// The person signs in there if needed and allows the widget; the code that
// comes back is exchanged for a token, which is stored and reused until it is
// revoked.
//
// Not part of the glance: signing in needs the full app, and the glance only
// says so.
class TerpControlSignIn {
    // The client the server knows the widget by. A watch cannot keep a secret,
    // so there is none; the state below and the fixed redirect are what bind
    // the answer to this request.
    private static var CLIENT_ID = "garmin";

    // Where the sign-in page sends its answer. The Connect IQ app on the phone
    // catches only this address for Authentication.makeOAuthRequest (Garmin's
    // docs; Communications' older variant used http://localhost), so it is
    // both the redirect_uri and the result URL, and the server's one redirect
    // for this client.
    private static var REDIRECT_URI = "connectiq://oauth";

    // Told :exchanging while the code is traded for a token, and finished
    // with null on success or with the reason it failed.
    private var _listener;

    function initialize(listener) {
        _listener = listener;
        // Logging in on the phone can take longer than a widget stays open.
        // An answer that arrives while the widget is closed is kept on the
        // watch and handed over here, at the next start, so this registers on
        // every start and not only when a sign-in begins.
        Authentication.registerForOAuthMessages(method(:onOAuthMessage));
    }

    // Puts a notification on the phone that opens the sign-in page.
    public function start() as Void {
        var state = newState();
        Storage.setValue("oauthState", state);

        Authentication.makeOAuthRequest(
            baseUrl() + "/oauth/authorize",
            {
                "response_type" => "code",
                "client_id" => CLIENT_ID,
                "redirect_uri" => REDIRECT_URI,
                "state" => state,
            },
            REDIRECT_URI,
            Authentication.OAUTH_RESULT_TYPE_URL,
            // The keys of the redirect's query, and the keys they are handed
            // over under; the same names on both sides.
            {
                "code" => "code",
                "state" => "state",
                "error" => "error",
            }
        );
    }

    // Whether a sign-in was started and has not come back yet - also across a
    // restart of the widget, since the answer may only arrive then.
    public static function isPending() as Boolean {
        return Storage.getValue("oauthState") != null;
    }

    function onOAuthMessage(message as Authentication.OAuthMessage) as Void {
        var expected = Storage.getValue("oauthState") as String?;
        var data = message.data as Dictionary?;
        // The response code of the message is documented as unreliable, so
        // only its data counts. No data, or no sign-in of ours waiting, is
        // nothing to act on.
        if (data == null || expected == null) {
            return;
        }

        // An answer to another request than the one that is waiting - an
        // older attempt, or a page that did not come from our server - is not
        // taken. The waiting request stays open and may still come back.
        if (!expected.equals(data["state"])) {
            _listener.onSignInFinished(:failed);
            return;
        }
        Storage.deleteValue("oauthState");

        var error = data["error"] as String?;
        if (error != null) {
            _listener.onSignInFinished(error.equals("access_denied") ? :denied : :failed);
            return;
        }
        var code = data["code"] as String?;
        if (code == null) {
            _listener.onSignInFinished(:failed);
            return;
        }

        _listener.onSignInExchanging();

        // The token route is OAuth's own and takes a form, not JSON.
        var options = {
            :method => Communications.HTTP_REQUEST_METHOD_POST,
            :headers => {
                "Content-Type" => Communications.REQUEST_CONTENT_TYPE_URL_ENCODED,
            },
            :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON,
        };
        var params = {
            "grant_type" => "authorization_code",
            "code" => code,
            // OAuth asks for the authorize request's redirect_uri again here.
            // The server does not check it for this client: a known Connect IQ
            // bug rewrites it to gcm://oauth in the web request that follows
            // a sign-in. Sent anyway, as the standard has it.
            "redirect_uri" => REDIRECT_URI,
            "client_id" => CLIENT_ID,
        };
        Communications.makeWebRequest(baseUrl() + "/oauth/token", params, options, method(:onReceiveToken));
    }

    function onReceiveToken(responseCode as Number, data as Dictionary or String or Null) as Void {
        var token = (responseCode == 200 && data instanceof Dictionary) ? (data["access_token"] as String?) : null;
        if (token == null || token.length() == 0) {
            // A 400 names the reason in `error` (an expired or used code is
            // `invalid_grant`); either way the person has to start over.
            _listener.onSignInFinished(:failed);
            return;
        }

        // The device list is keyed by the token it was read with, so a token
        // of another account does not show this one's devices.
        Storage.setValue("apiToken", token);
        _listener.onSignInFinished(null);
    }

    // The OAuth routes sit beside /v1, not under it: they are the sign-in's,
    // not the API's.
    private function baseUrl() as String {
        return Properties.getValue("api_base_url_prop") as String;
    }

    // Binds the answer to this request, so a redirect somebody else started
    // cannot hand the watch their code. Not a secret beyond this sign-in, so
    // the watch's random numbers are good enough.
    private function newState() as String {
        Math.srand(Time.now().value() ^ System.getTimer());
        var state = Time.now().value().format("%08x");
        for (var i = 0; i < 4; i++) {
            state += Math.rand().format("%08x");
        }
        return state;
    }
}
