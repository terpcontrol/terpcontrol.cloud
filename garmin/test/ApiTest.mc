import Toybox.Lang;
import Toybox.Test;

// Stands in for a page: keeps what the API tells it.
class FakeView {
    public var error as String?;
    public var values as Dictionary?;
    public var lastHeard as TerpControlReading?;
    public var devicesReady as Number = 0;

    function initialize() {
    }

    function onDeviceResolved(device as Dictionary) as Void {
    }

    function onLatestValuesLoaded(loaded as Dictionary, heard as TerpControlReading?) as Void {
        values = loaded;
        lastHeard = heard;
    }

    function onError(message as String) as Void {
        error = message;
    }

    function onDevicesReady(arg) as Void {
        devicesReady++;
    }
}

(:test)
function aValueKeepsTheStateTheServerGaveIt(logger as Logger) as Boolean {
    var view = new FakeView();
    var api = new TerpControlApi(view);
    api.onReceiveLive(200, { "metrics" => { "temperature" => metric(24, 7 * 86400, "offline") }, "outputs" => {} }, [["temperature", "co2"], {}, view]);

    var temperature = view.values["temperature"] as TerpControlReading;
    Test.assertEqual(24, temperature.value);
    Test.assertEqual("7 d", temperature.age());
    return temperature.isOffline() && view.values["co2"].value == null;
}

(:test)
function aLightWithADeadSensorIsNotOffline(logger as Logger) as Boolean {
    var view = new FakeView();
    var api = new TerpControlApi(view);
    api.onReceiveLive(200, {
        "metrics" => { "temperature" => metric(24, 3 * 3600, "offline") },
        "outputs" => { "light" => metric(0, 20, "live") },
    }, [["temperature"], {}, view]);

    return view.lastHeard.isLive() && view.values["temperature"].isOffline();
}

(:test)
function aFailureReachesOnlyThePageThatAsked(logger as Logger) as Boolean {
    var before = new FakeView();
    var now = new FakeView();
    var api = new TerpControlApi(now);

    api.onReceiveLive(500, null, [[], {}, before]);
    api.onReceiveOutputs(500, null, [[], {}, before]);
    api.onReceiveSeries(500, null, [[], "co2", 600, {}, before]);
    api.onReceiveDevices(500, null, [before.method(:onDevicesReady), null, before]);
    api.onReceiveFrames(500, null, before);
    api.onReceiveWebcamImage(500, null, [null, before]);
    api.onReceiveSetMaintenance(500, null, [5, before]);
    Test.assert(now.error == null && before.error == null);

    api.onReceiveSeries(500, null, [[], "co2", 600, {}, now]);
    return now.error != null;
}

(:test)
function aChartForgetsItsErrorWhenItLoadsAgain(logger as Logger) as Boolean {
    var chart = new TerpControlChartView("1 hour", null);
    chart.onError("Request timeout");
    Test.assert(chart.hasError());
    chart.onSeriesLoading();
    Test.assert(!chart.hasError());

    chart.onError("Request timeout");
    chart.onSeriesLoaded({});
    return !chart.hasError();
}

(:test)
function aFailedCameraListIsNotTakenForNoCamera(logger as Logger) as Boolean {
    var view = new FakeView();
    var api = new TerpControlApi(view);

    api.onReceiveCameras(500, null, [[{ "id" => "a" }], [view.method(:onDevicesReady), null, view]]);
    Test.assertEqual(1, view.devicesReady);
    Test.assert(!api.getDevices()[0].hasKey("camera"));
    api.onDeviceForWebcam(view);
    Test.assertEqual("Failed to load the cameras\n", view.error);

    api.onReceiveCameras(200, { "items" => [{ "id" => "cam", "deviceId" => "b", "removedAt" => null }] },
        [[{ "id" => "a" }, { "id" => "b" }], [view.method(:onDevicesReady), null, view]]);
    Test.assertEqual("cam", api.getDevices()[1]["camera"]);
    Test.assert(api.getDevices()[0].hasKey("camera"));
    api.onDeviceForWebcam(view);
    Test.assertEqual("No camera on this device\n", view.error);
    api.refreshDevices();
    return true;
}
