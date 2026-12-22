import Toybox.Graphics;
import Toybox.WatchUi;
import Toybox.System;
import Toybox.Communications;
import Toybox.Lang;
import Toybox.Time.Gregorian;
import Toybox.Time;
import Toybox.Math;

class TerpControlValuesView extends WatchUi.View {
    private var _latestValues as Dictionary?;
    private var _deviceType as String?;
    private var _error as String?;

    function initialize() {
        View.initialize();
    }

    // Load your resources here
    function onLayout(dc as Dc) as Void {
    }

    function onShow() as Void {
    }

    function onUpdate(dc as Dc) as Void {
        View.onUpdate(dc);
        dc.clear();

        if (_error != null) {
            dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
            dc.drawText(dc.getWidth() / 2, dc.getHeight() / 2, Graphics.FONT_XTINY, "Error: " + _error, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
            return;
        }

        if (_latestValues == null) {
            var icon = WatchUi.loadResource(Rez.Drawables.LauncherIcon);
            dc.drawBitmap((dc.getWidth() - icon.getWidth()) / 2, (dc.getHeight() - icon.getHeight()) / 2, icon);
            return;
        }

        var newest = TerpControlReading.newestOf(_latestValues);
        var offline = newest != null && newest.isOffline();
        var types = TerpControlDevices.valueTypes(_deviceType);
        var lines = [] as Array<String>;
        var colors = [] as Array<Number>;
        if (offline) {
            lines.add("Offline for " + newest.age());
            colors.add(Graphics.COLOR_WHITE);
        }
        for (var i = 0; i < types.size(); i++) {
            var type = types[i];
            var reading = _latestValues[type] as TerpControlReading?;
            if (offline && TerpControlDevices.isOutput(type)) {
                continue;
            }
            var line = TerpControlDevices.label(type) + ": " + TerpControlUtils.readingToDisplay(reading, type);
            if (!offline && reading != null && reading.isOffline()) {
                // One sensor that has gone silent while the others report.
                line += " (" + reading.age() + " ago)";
            }
            lines.add(line);
            colors.add(reading != null && !reading.isLive() ? Graphics.COLOR_LT_GRAY : Graphics.COLOR_WHITE);
        }

        var x = (dc.getWidth() - dc.getTextWidthInPixels("Temperature: 00°C", Graphics.FONT_XTINY)) / 2;
        var lineHeight = dc.getFontHeight(Graphics.FONT_XTINY);
        var y = (dc.getHeight() - lines.size() * lineHeight) / 2;
        for (var i = 0; i < lines.size(); i++) {
            dc.setColor(colors[i], Graphics.COLOR_BLACK);
            dc.drawText(x, y + i * lineHeight, Graphics.FONT_XTINY, lines[i], Graphics.TEXT_JUSTIFY_LEFT);
        }
    }

    function onHide() as Void {
    }

    function onDeviceResolved(device as Dictionary) as Void {
        _deviceType = device["type"];
    }

    function onLatestValuesLoaded(values as Dictionary) as Void {
        _latestValues = values;
        _error = null;
        WatchUi.requestUpdate();
    }

    function onError(error as String) as Void {
        _error = error;
        WatchUi.requestUpdate();
    }
}
