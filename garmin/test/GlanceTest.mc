import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
import Toybox.Test;

// Something as wide as the glance to measure on; the font is the watch's own.
function glanceDc(width as Number) as Dc {
    return (Graphics.createBufferedBitmap({ :width => width, :height => 81 }).get() as BufferedBitmap).getDc();
}

(:test)
function theLastLineOfTheGlanceFitsAFenix8(logger as Logger) as Boolean {
    // The glance of the 47 mm watch, and on the 51 mm one, whose font is larger, that of its own.
    var dc = glanceDc(System.getDeviceSettings().screenWidth == 260 ? 198 : 217);
    Test.assertEqual("Lights 100% | VPD 0.91kPa", TerpControlGlanceView.lightsAndVpd(dc, "100%", "0.91kPa"));

    var longest = [["100%", "0.91kPa"], ["n/a %", "0.95kPa"], ["100%", "n/a kPa"], ["n/a %", "n/a kPa"]];
    for (var i = 0; i < longest.size(); i++) {
        var line = TerpControlGlanceView.lightsAndVpd(dc, longest[i][0], longest[i][1]);
        logger.debug(line + ": " + dc.getTextWidthInPixels(line, Graphics.FONT_XTINY));
        if (dc.getTextWidthInPixels(line, Graphics.FONT_XTINY) > dc.getWidth()) {
            return false;
        }
    }
    return true;
}

(:test)
function aTighterGlanceLeavesTheUnitOut(logger as Logger) as Boolean {
    Test.assertEqual("Lights 100% | VPD 0.91", TerpControlGlanceView.lightsAndVpd(glanceDc(100), "100%", "0.91kPa"));
    Test.assertEqual("VPD 0.91kPa", TerpControlGlanceView.lightsAndVpd(glanceDc(198), null, "0.91kPa"));
    return true;
}
