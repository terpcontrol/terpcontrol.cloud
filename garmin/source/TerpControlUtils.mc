import Toybox.Graphics;
import Toybox.Math;
import Toybox.Lang;
import Toybox.Time.Gregorian;
import Toybox.Time;

class TerpControlUtils {
    (:glance)
    public static var TYPE_TO_UNIT = {
        "co2" => "ppm",
        "temperature" => "°C",
        "humidity" => "%",
        "out_light" => "%",
        "out_dehumidifier" => "%",
        "out_co2" => "%",
        "out_heater" => "%",
        "vpd" => "kPa",
    };

    (:glance)
    public static var TYPE_TO_SCALE = {
        "co2" => null,
        "temperature" => null,
        "humidity" => 100,
        "out_light" => 100,
        "out_dehumidifier" => 1,
        "out_co2" => 1,
        "out_heater" => 1,
        "vpd" => 2,
    };

    (:glance)
    static function parseISODate(date) {
        if (date.length() < 20) {
            return null;
        }

        var moment = Gregorian.moment({
            :year => date.substring( 0, 4).toNumber(),
            :month => date.substring( 5, 7).toNumber(),
            :day => date.substring( 8, 10).toNumber(),
            :hour => date.substring(11, 13).toNumber(),
            :minute => date.substring(14, 16).toNumber(),
            :second => date.substring(17, 19).toNumber()
        });
        var suffix = date.substring(19, date.length());

        // skip over to time zone
        var tz = 0;
        if (suffix.substring(tz, tz + 1).equals(".")) {
            while (tz < suffix.length()) {
                var first = suffix.substring(tz, tz + 1);
                if ("-+Z".find(first) != null) {
                    break;
                }
                tz++;
            }
        }

        if (tz >= suffix.length()) {
            // no timezone given
            return null;
        }

        var tzOffset = 0;
        if (!suffix.substring(tz, tz + 1).equals("Z")) {
            // +HH:MM
            if (suffix.length() - tz < 6) {
                return null;
            }
            tzOffset = suffix.substring(tz + 1, tz + 3).toNumber() * Gregorian.SECONDS_PER_HOUR;
            tzOffset += suffix.substring(tz + 4, tz + 6).toNumber() * Gregorian.SECONDS_PER_MINUTE;

            var sign = suffix.substring(tz, tz + 1);
            if (sign.equals("+")) {
                tzOffset = -tzOffset;
            } else if (sign.equals("-") && tzOffset == 0) {
                // -00:00 denotes unknown timezone
                return null;
            }
        }
        return moment.add(new Time.Duration(tzOffset));
    }

    // What the API expects an instant to look like: ISO 8601 in UTC, which is
    // also what it answers.
    (:glance)
    static function toISODate(moment as Time.Moment) as String {
        var at = Gregorian.utcInfo(moment, Time.FORMAT_SHORT);
        return at.year.format("%04d") + "-" + at.month.format("%02d") + "-" + at.day.format("%02d")
            + "T" + at.hour.format("%02d") + ":" + at.min.format("%02d") + ":" + at.sec.format("%02d") + "Z";
    }

    // How long ago an instant is, in its largest whole unit.
    (:glance)
    static function ageOf(instant as Time.Moment) as String {
        var minutes = (Time.now().value() - instant.value()) / 60;
        if (minutes < 60) {
            return (minutes > 0 ? minutes : 0) + " min";
        }
        return minutes < 24 * 60 ? minutes / 60 + " h" : minutes / (24 * 60) + " d";
    }

    // reading is null while it is still loading.
    (:glance)
    static function readingToDisplay(reading as TerpControlReading?, type as String) as String {
        if (reading == null) {
            return "...";
        }
        var value = reading.value;
        return value != null ? valueToDisplay(value, type, true) : "n/a " + (TYPE_TO_UNIT as Dictionary<String, String>)[type];
    }

    (:glance)
    static function valueToDisplay(value as Numeric, type as String, longUnit as Boolean) as String {
        var unit = TYPE_TO_UNIT[type] as String;
        var scale = TYPE_TO_SCALE[type] as Number;
        if (scale == null || scale > 1) {
            var roundedValue;
            if (scale != null && scale > 1 && scale <= 2) {
                roundedValue = ((100 * value).toNumber().toFloat() / 100).format("%.2f");
            } else {
                roundedValue = Math.round(value).toNumber();
            }

            return roundedValue + (longUnit || unit.length() < 3 ? unit : "");
        } else if (value >= 1) {
            return "ON";
        } else if (value <= 0) {
            return "OFF";
        } else {
            return Math.round(value * 100.0).toNumber() + (longUnit || unit.length() < 3 ? unit : "");
        }
    }

    // Counts down as "5:30" or "1:05:30" - shorter than the webapp's "1h 5m 30s"
    // and easier to read at a glance on a watch.
    static function secondsToDuration(seconds as Number) as String {
        var hours = seconds / 3600;
        var minutes = (seconds / 60) % 60;
        var remainingSeconds = seconds % 60;

        if (hours > 0) {
            return hours.format("%d") + ":" + minutes.format("%02d") + ":" + remainingSeconds.format("%02d");
        }
        return minutes.format("%d") + ":" + remainingSeconds.format("%02d");
    }

    (:glance)
    static function join(parts as Array, separator as String) as String {
        var result = "";
        for (var i = 0; i < parts.size(); i++) {
            result += (i > 0 ? separator : "") + parts[i];
        }
        return result;
    }

    // Drops the blanks around a text; Monkey C's String has no trim. A token
    // pasted into the settings on a phone often brings a space or a line
    // break along, and the server would refuse it for that.
    (:glance)
    static function trim(text as String) as String {
        var chars = text.toCharArray();
        var start = 0;
        var stop = chars.size();
        while (start < stop && isBlank(chars[start])) {
            start++;
        }
        while (stop > start && isBlank(chars[stop - 1])) {
            stop--;
        }
        return text.substring(start, stop) as String;
    }

    // A space, a tab, a line break or any other control character.
    (:glance)
    private static function isBlank(c as Char) as Boolean {
        return c.toNumber() <= 32;
    }
}
