import Toybox.Lang;
import Toybox.Time;

// The newest value of one sensor or output and how old it is. The API answers
// readings of up to a month ago; their state is the server's verdict and says
// whether they still are what the device measures.
(:glance)
class TerpControlReading {
    // Null when there is none: the device has no such sensor or did not report
    // the output.
    public var value as Numeric?;
    public var measuredAt as Time.Moment?;
    public var state as String;

    function initialize(value as Numeric?, measuredAt as Time.Moment?, state as String) {
        self.value = value;
        self.measuredAt = measuredAt;
        self.state = state;
    }

    // metric is one of the live read's, null for a sensor the device never had.
    static function fromMetric(metric as Dictionary?) as TerpControlReading {
        if (metric == null || metric["value"] == null) {
            return new TerpControlReading(null, null, "live");
        }
        var instant = metric["measuredAt"];
        return new TerpControlReading(metric["value"], instant != null ? TerpControlUtils.parseISODate(instant) : null, metric["state"]);
    }

    static function ofOutput(outputValue as Numeric?, sample as TerpControlReading?) as TerpControlReading {
        if (sample == null) {
            return new TerpControlReading(outputValue, null, "live");
        }
        return new TerpControlReading(outputValue, sample.measuredAt, sample.state);
    }

    // The newest reading, which says when the device was last heard, or null
    // when there is none at all. readings maps a type to its reading, or to
    // null while that is still loading.
    static function newestOf(readings as Dictionary) as TerpControlReading? {
        var newest = null as TerpControlReading?;
        var all = readings.values();
        for (var i = 0; i < all.size(); i++) {
            var reading = all[i] as TerpControlReading?;
            if (reading != null && reading.measuredAt != null
                && (newest == null || reading.measuredAt.value() > newest.measuredAt.value())) {
                newest = reading;
            }
        }
        return newest;
    }

    function isLive() as Boolean {
        return state.equals("live");
    }

    function isOffline() as Boolean {
        return state.equals("offline");
    }

    // How long ago it was measured, such as "3 h".
    function age() as String {
        return measuredAt != null ? TerpControlUtils.ageOf(measuredAt) : "";
    }

    // Whether it calls for attention. No reading and one of a device that has
    // gone silent say nothing about the tent as it is now.
    function isOutside(min as Numeric, max as Numeric) as Boolean {
        return value != null && !isOffline() && (value <= min || value >= max);
    }
}
