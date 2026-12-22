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

    // The newest of everything the live read answers, which says when the device
    // was last heard, or null when there is nothing at all. The outputs count as
    // much as the sensors: a light whose sensor has failed goes on sending them.
    static function lastHeard(live as Dictionary) as TerpControlReading? {
        var newest = null as TerpControlReading?;
        var all = (live["metrics"] as Dictionary).values();
        all.addAll((live["outputs"] as Dictionary).values());
        for (var i = 0; i < all.size(); i++) {
            var reading = fromMetric(all[i] as Dictionary?);
            if (reading.measuredAt != null && (newest == null || reading.measuredAt.value() > newest.measuredAt.value())) {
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
