import Toybox.Lang;
import Toybox.Test;
import Toybox.Time;

function secondsAgo(seconds as Number) as String {
    return TerpControlUtils.toISODate(Time.now().subtract(new Time.Duration(seconds)));
}

function metric(value as Numeric?, ageSeconds as Number, state as String) as Dictionary {
    return { "value" => value, "measuredAt" => secondsAgo(ageSeconds), "state" => state };
}

(:test)
function aSensorTheDeviceDoesNotHaveIsNoAlarm(logger as Logger) as Boolean {
    var none = TerpControlReading.fromMetric(null);
    var never = TerpControlReading.fromMetric({ "value" => null, "measuredAt" => null, "state" => "offline" });

    Test.assertEqual("n/a ppm", TerpControlUtils.readingToDisplay(none, "co2"));
    Test.assertEqual("n/a ppm", TerpControlUtils.readingToDisplay(never, "co2"));
    return !none.isOutside(300, 8000) && !never.isOutside(300, 8000);
}

(:test)
function aReadingOutsideItsLimitsIsAnAlarmUntilTheDeviceIsSilent(logger as Logger) as Boolean {
    return TerpControlReading.fromMetric(metric(250, 20, "live")).isOutside(300, 8000)
        && TerpControlReading.fromMetric(metric(250, 300, "stale")).isOutside(300, 8000)
        && !TerpControlReading.fromMetric(metric(250, 86400, "offline")).isOutside(300, 8000);
}

(:test)
function aTemperatureBelowZeroIsAReading(logger as Logger) as Boolean {
    Test.assertEqual("-5°C", TerpControlUtils.readingToDisplay(TerpControlReading.fromMetric(metric(-5, 20, "live")), "temperature"));
    return true;
}

(:test)
function anAgeIsSaidInItsLargestWholeUnit(logger as Logger) as Boolean {
    var now = Time.now();
    Test.assertEqual("0 min", TerpControlUtils.ageOf(now.add(new Time.Duration(30))));
    Test.assertEqual("11 min", TerpControlUtils.ageOf(now.subtract(new Time.Duration(11 * 60 + 30))));
    Test.assertEqual("23 h", TerpControlUtils.ageOf(now.subtract(new Time.Duration(23 * 3600 + 1800))));
    Test.assertEqual("29 d", TerpControlUtils.ageOf(now.subtract(new Time.Duration(29 * 86400 + 3600))));
    return true;
}

(:test)
function theNewestReadingSaysWhenTheDeviceWasHeard(logger as Logger) as Boolean {
    var newest = TerpControlReading.newestOf({
        "co2" => TerpControlReading.fromMetric(metric(800, 5 * 86400, "offline")),
        "temperature" => TerpControlReading.fromMetric(metric(24, 20, "live")),
        "humidity" => TerpControlReading.fromMetric(null),
        "out_light" => null,
    });
    Test.assertEqual(24, newest.value);
    return newest.isLive() && TerpControlReading.newestOf({ "co2" => TerpControlReading.fromMetric(null) }) == null;
}
