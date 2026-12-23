import Toybox.Graphics;
import Toybox.WatchUi;
import Toybox.System;
import Toybox.Communications;
import Toybox.Lang;
import Toybox.Time.Gregorian;
import Toybox.Time;
import Toybox.Math;
import Toybox.Application.Properties;

(:glance)
class TerpControlGlanceView extends WatchUi.GlanceView {
    private var _api as TerpControlApi;
    private var _latestValues as Dictionary?;
    private var _lastHeard as TerpControlReading?;
    private var _deviceType as String?;
    private var _error as String?;
    // Why there is nothing to show: no API token, or one that was refused.
    private var _signInReason as Symbol?;

    function initialize() {
        GlanceView.initialize();

        // The glance follows whichever device was last selected in the app.
        _api = new TerpControlApi(self);
        _api.loadLatestValues(true);
    }

    // Load your resources here
    function onLayout(dc as Dc) as Void {
    }

    function onShow() as Void {
    }

    function onUpdate(dc as Dc) as Void {
        View.onUpdate(dc);
        dc.clear();
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_BLACK);

        var message = "Terp Control";

        if (_signInReason != null) {
            // Signing in needs the app's page and the phone; the glance only
            // points there - or, for a token in the settings, at those.
            message += "\n" + WatchUi.loadResource(_signInReason == :invalidSetting ? Rez.Strings.ApiTokenInvalid : Rez.Strings.GlanceSignIn);
        } else if (_error != null) {
            message += "\n" + _error;
        } else if (_latestValues == null) {
            message += "\nLoading...\n";
        } else {
            var lastHeard = _lastHeard;
            var offline = lastHeard != null && lastHeard.isOffline();

            var sensors = [];
            if (TerpControlDevices.supports(_deviceType, "temperature")) {
                sensors.add(display("temperature"));
            }
            if (TerpControlDevices.supports(_deviceType, "humidity")) {
                sensors.add(display("humidity"));
            }
            if (TerpControlDevices.supports(_deviceType, "co2")) {
                sensors.add(display("co2"));
            }

            var lights = TerpControlDevices.supports(_deviceType, "out_light") ? display("out_light") : null;
            var lastLine = offline ? "Offline for " + lastHeard.age() : lightsAndVpd(dc, lights, display("vpd"));

            message += "\n" + TerpControlUtils.join(sensors, " | ") + "\n" + lastLine;

            if (isOutOfBounds("temperature", "threshold_temp_min_prop", "threshold_temp_max_prop")
                || isOutOfBounds("humidity", "threshold_humidity_min_prop", "threshold_humidity_max_prop")
                || isOutOfBounds("co2", "threshold_co2_min_prop", "threshold_co2_max_prop")) {
                dc.setColor(Graphics.COLOR_RED, Graphics.COLOR_BLACK);
            } else if (lastHeard != null && !lastHeard.isLive()) {
                dc.setColor(Graphics.COLOR_LT_GRAY, Graphics.COLOR_BLACK);
            }
        }

        dc.drawText(0, dc.getHeight() / 2, Graphics.FONT_XTINY, message, Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    function onHide() as Void {
    }

    function onDeviceResolved(device as Dictionary) as Void {
        _deviceType = device["type"];
    }

    // lastHeard is the newest thing the device sent, null when there is nothing.
    function onLatestValuesLoaded(values as Dictionary, lastHeard as TerpControlReading?) as Void {
        _latestValues = values;
        _lastHeard = lastHeard;
        WatchUi.requestUpdate();
    }

    function onError(error as String) as Void {
        _error = error;
        WatchUi.requestUpdate();
    }

    // reason is :missing, :revoked or :invalidSetting.
    function onSignInRequired(reason as Symbol) as Void {
        _signInReason = reason;
        WatchUi.requestUpdate();
    }

    // A glance is narrower than the screen and cuts off what does not fit. With
    // the unit this fills all but a few pixels of a Fenix 8 of 47 mm, so a watch
    // that is tighter still leaves it out.
    static function lightsAndVpd(dc as Dc, lights as String?, vpd as String) as String {
        var line = (lights != null ? "Lights " + lights + " | " : "") + "VPD " + vpd;
        var unit = line.find("kPa");
        if (unit != null && dc.getTextWidthInPixels(line, Graphics.FONT_XTINY) > dc.getWidth()) {
            return line.substring(0, unit) as String;
        }
        return line;
    }

    private function display(type as String) as String {
        var reading = _latestValues[type] as TerpControlReading?;
        if (reading != null && reading.isOffline() && _lastHeard != null && !_lastHeard.isOffline()) {
            // A sensor that has gone silent while the device still reports. There
            // is no room for its age here; the values page says it.
            reading = new TerpControlReading(null, null, "live");
        }
        return TerpControlUtils.readingToDisplay(reading, type);
    }

    private function isOutOfBounds(type as String, minProperty as String, maxProperty as String) as Boolean {
        var reading = _latestValues[type] as TerpControlReading?;
        return reading != null && reading.isOutside(Properties.getValue(minProperty) as Numeric, Properties.getValue(maxProperty) as Numeric);
    }
}
