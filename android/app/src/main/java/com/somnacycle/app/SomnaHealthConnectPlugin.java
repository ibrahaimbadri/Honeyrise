package com.somnacycle.app;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;

import androidx.activity.ComponentActivity;
import androidx.activity.result.ActivityResultLauncher;
import androidx.health.connect.client.HealthConnectClient;
import androidx.health.connect.client.PermissionController;
import androidx.health.connect.client.permission.HealthPermission;
import androidx.health.connect.client.records.HeartRateRecord;
import androidx.health.connect.client.records.Record;
import androidx.health.connect.client.records.SleepSessionRecord;
import androidx.health.connect.client.records.metadata.Device;
import androidx.health.connect.client.records.metadata.Metadata;
import androidx.health.connect.client.request.ReadRecordsRequest;
import androidx.health.connect.client.response.InsertRecordsResponse;
import androidx.health.connect.client.response.ReadRecordsResponse;
import androidx.health.connect.client.time.TimeRangeFilter;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import kotlin.coroutines.Continuation;
import kotlin.coroutines.CoroutineContext;
import kotlin.coroutines.EmptyCoroutineContext;
import kotlin.jvm.JvmClassMappingKt;
import kotlin.jvm.functions.Function2;

/**
 * Health Connect write-back.
 *
 * Health Connect's client API is Kotlin-suspend based. Rather than pull Kotlin
 * into this module, we bridge the suspend calls with a tiny reflective
 * {@code runBlocking} on a worker thread. The coroutines runtime is already on
 * the classpath through androidx, so nothing extra ships.
 *
 * The recorded night is written ONCE, at wake time, with a stable
 * {@code clientRecordId} (our session id) so a retried write replaces rather than
 * duplicates. Sessions are only written after they have finished, which is what
 * the platform requires.
 */
@CapacitorPlugin(name = "SomnaHealthConnect")
public class SomnaHealthConnectPlugin extends Plugin {

    private static final String WRITE_SLEEP = "android.permission.health.WRITE_SLEEP";
    private static final String READ_SLEEP = "android.permission.health.READ_SLEEP";
    private static final String READ_HEART_RATE = "android.permission.health.READ_HEART_RATE";

    private ActivityResultLauncher<Set<String>> permissionLauncher;
    private PluginCall pendingPermissionCall;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    @Override
    public void load() {
        try {
            permissionLauncher =
                ((ComponentActivity) getActivity())
                    .registerForActivityResult(
                        PermissionController.createRequestPermissionResultContract(),
                        granted -> {
                            if (pendingPermissionCall == null) return;
                            JSObject result = new JSObject();
                            JSArray list = new JSArray();
                            for (String permission : granted) {
                                list.put(permission);
                            }
                            result.put("granted", list);
                            result.put("canWriteSleep", granted.contains(writeSleepPermission()));
                            result.put("canReadSleep", granted.contains(readSleepPermission()));
                            result.put("canReadHeartRate", granted.contains(readHeartRatePermission()));
                            pendingPermissionCall.resolve(result);
                            pendingPermissionCall = null;
                        });
        } catch (Exception error) {
            permissionLauncher = null;
            android.util.Log.w("Honeyrise", "Health Connect permission launcher unavailable", error);
        }
    }

    private String writeSleepPermission() {
        try {
            return HealthPermission.Companion.getWritePermission(
                JvmClassMappingKt.getKotlinClass(SleepSessionRecord.class));
        } catch (Throwable ignored) {
            return WRITE_SLEEP;
        }
    }

    private String readSleepPermission() {
        try {
            return HealthPermission.Companion.getReadPermission(
                JvmClassMappingKt.getKotlinClass(SleepSessionRecord.class));
        } catch (Throwable ignored) {
            return READ_SLEEP;
        }
    }

    private String readHeartRatePermission() {
        try {
            return HealthPermission.Companion.getReadPermission(
                JvmClassMappingKt.getKotlinClass(HeartRateRecord.class));
        } catch (Throwable ignored) {
            return READ_HEART_RATE;
        }
    }

    private int sdkStatus() {
        try {
            return HealthConnectClient.Companion.getSdkStatus(getContext());
        } catch (Throwable error) {
            return HealthConnectClient.SDK_UNAVAILABLE;
        }
    }

    /** Availability + what the user still needs to grant. */
    @PluginMethod
    public void getHealthStatus(PluginCall call) {
        int status = sdkStatus();
        JSObject result = new JSObject();
        result.put("available", status == HealthConnectClient.SDK_AVAILABLE);
        result.put("sdkStatus", status);
        result.put("platform", "android");
        result.put(
            "statusText",
            status == HealthConnectClient.SDK_AVAILABLE
                ? "Health Connect is available"
                : status == HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED
                ? "The Health Connect app needs an update"
                : "Health Connect is not installed on this device");

        if (status == HealthConnectClient.SDK_AVAILABLE) {
            worker.execute(() -> {
                try {
                    HealthConnectClient client =
                        HealthConnectClient.Companion.getOrCreate(getContext());
                    @SuppressWarnings("unchecked")
                    Set<String> granted = (Set<String>) runBlocking(continuation ->
                        client.getPermissionController().getGrantedPermissions(cast(continuation)));
                    JSArray list = new JSArray();
                    boolean canWrite = false;
                    boolean canRead = false;
                    boolean canReadHr = false;
                    if (granted != null) {
                        for (String permission : granted) {
                            list.put(permission);
                            if (permission.equals(writeSleepPermission())) canWrite = true;
                            if (permission.equals(readSleepPermission())) canRead = true;
                            if (permission.equals(readHeartRatePermission())) canReadHr = true;
                        }
                    }
                    result.put("granted", list);
                    result.put("canWriteSleep", canWrite);
                    result.put("canReadSleep", canRead);
                    result.put("canReadHeartRate", canReadHr);
                    call.resolve(result);
                } catch (Throwable error) {
                    result.put("canWriteSleep", false);
                    result.put("error", String.valueOf(error.getMessage()));
                    call.resolve(result);
                }
            });
            return;
        }

        result.put("canWriteSleep", false);
        call.resolve(result);
    }

    @PluginMethod
    public void requestHealthPermissions(PluginCall call) {
        if (sdkStatus() != HealthConnectClient.SDK_AVAILABLE) {
            call.reject("Health Connect is not available on this device.");
            return;
        }
        if (permissionLauncher == null) {
            call.reject("The Health Connect permission screen could not be opened.");
            return;
        }
        if (pendingPermissionCall != null) {
            call.reject("A Health Connect permission request is already running.");
            return;
        }

        Set<String> permissions = new HashSet<>();
        permissions.add(writeSleepPermission());
        permissions.add(readSleepPermission());
        permissions.add(readHeartRatePermission());

        pendingPermissionCall = call;
        try {
            permissionLauncher.launch(permissions);
        } catch (Exception error) {
            pendingPermissionCall = null;
            call.reject("Could not open the Health Connect permission screen: " + error.getMessage());
        }
    }

    /**
     * Writes one finished sleep session.
     * Expected shape:
     * { startTimeMillis, endTimeMillis, title, clientRecordId,
     *   stages: [{ startTimeMillis, endTimeMillis, stage: AWAKE|LIGHT|DEEP|REM }] }
     */
    @PluginMethod
    public void writeSleepSession(PluginCall call) {
        if (sdkStatus() != HealthConnectClient.SDK_AVAILABLE) {
            call.reject("Health Connect is not available on this device.");
            return;
        }

        Long start = call.getLong("startTimeMillis");
        Long end = call.getLong("endTimeMillis");
        if (start == null || end == null || start <= 0 || end <= start) {
            call.reject("A sleep session needs a valid start and end time.");
            return;
        }

        String title = call.getString("title", "Honeyrise sleep");
        String clientRecordId = call.getString("clientRecordId", "somna-" + start);

        JSArray stagePayload = call.getArray("stages");
        List<SleepSessionRecord.Stage> stages = new ArrayList<>();
        if (stagePayload != null) {
            for (int index = 0; index < stagePayload.length(); index++) {
                JSONObject item;
                try {
                    item = stagePayload.getJSONObject(index);
                } catch (Exception error) {
                    continue;
                }
                long stageStart = item.optLong("startTimeMillis", 0);
                long stageEnd = item.optLong("endTimeMillis", 0);
                if (stageStart <= 0 || stageEnd <= stageStart) continue;
                // Clamp inside the session so Health Connect does not reject it.
                stageStart = Math.max(stageStart, start);
                stageEnd = Math.min(stageEnd, end);
                if (stageEnd <= stageStart) continue;
                stages.add(
                    new SleepSessionRecord.Stage(
                        Instant.ofEpochMilli(stageStart),
                        Instant.ofEpochMilli(stageEnd),
                        stageType(item.optString("stage", "LIGHT"))));
            }
        }

        final long startMillis = start;
        final long endMillis = end;
        final List<SleepSessionRecord.Stage> finalStages = stages;
        final String finalTitle = title;
        final String finalClientRecordId = clientRecordId;

        worker.execute(() -> {
            try {
                HealthConnectClient client =
                    HealthConnectClient.Companion.getOrCreate(getContext());

                Instant startInstant = Instant.ofEpochMilli(startMillis);
                Instant endInstant = Instant.ofEpochMilli(endMillis);
                ZoneId zone = ZoneId.systemDefault();
                ZoneOffset startOffset = zone.getRules().getOffset(startInstant);
                ZoneOffset endOffset = zone.getRules().getOffset(endInstant);

                Device device = new Device(Device.TYPE_PHONE, "Honeyrise", "Honeyrise");
                Metadata metadata =
                    Metadata.Companion.autoRecordedWithId(finalClientRecordId, device);

                SleepSessionRecord record =
                    new SleepSessionRecord(
                        startInstant,
                        startOffset,
                        endInstant,
                        endOffset,
                        metadata,
                        finalTitle,
                        null,
                        finalStages);

                runBlocking(continuation -> {
                    Continuation<InsertRecordsResponse> typed = cast(continuation);
                    return client.insertRecords(Collections.singletonList((Record) record), typed);
                });

                JSObject result = new JSObject();
                result.put("written", true);
                result.put("clientRecordId", finalClientRecordId);
                result.put("stageCount", finalStages.size());
                call.resolve(result);
            } catch (Throwable error) {
                call.reject("Health Connect write failed: " + describe(error));
            }
        });
    }

    /**
     * Sleep sessions other apps wrote (a watch's companion app, Google Fit) since {@code sinceMillis}.
     * Our own records are left out. Health Connect only allows this while the app is on screen.
     */
    @PluginMethod
    public void readSleepSessions(PluginCall call) {
        JSObject result = new JSObject();
        JSArray sessions = new JSArray();
        result.put("sessions", sessions);
        if (sdkStatus() != HealthConnectClient.SDK_AVAILABLE) {
            call.resolve(result);
            return;
        }
        Long since = call.getLong("sinceMillis");
        final long sinceMillis =
            since == null || since <= 0 ? System.currentTimeMillis() - 14L * 24L * 3600L * 1000L : since;

        worker.execute(() -> {
            try {
                HealthConnectClient client = HealthConnectClient.Companion.getOrCreate(getContext());
                ReadRecordsRequest<SleepSessionRecord> request =
                    new ReadRecordsRequest<>(
                        JvmClassMappingKt.getKotlinClass(SleepSessionRecord.class),
                        TimeRangeFilter.after(Instant.ofEpochMilli(sinceMillis)),
                        Collections.emptySet(),
                        true,
                        1000,
                        null);
                @SuppressWarnings("unchecked")
                ReadRecordsResponse<SleepSessionRecord> response =
                    (ReadRecordsResponse<SleepSessionRecord>)
                        runBlocking(continuation -> client.readRecords(request, cast(continuation)));

                final String self = getContext().getPackageName();
                for (SleepSessionRecord record : response.getRecords()) {
                    String source = record.getMetadata().getDataOrigin().getPackageName();
                    if (self.equals(source)) continue;
                    JSObject item = new JSObject();
                    item.put("startTimeMillis", record.getStartTime().toEpochMilli());
                    item.put("endTimeMillis", record.getEndTime().toEpochMilli());
                    item.put("source", source);
                    JSArray stages = new JSArray();
                    for (SleepSessionRecord.Stage stage : record.getStages()) {
                        JSObject entry = new JSObject();
                        entry.put("startTimeMillis", stage.getStartTime().toEpochMilli());
                        entry.put("endTimeMillis", stage.getEndTime().toEpochMilli());
                        entry.put("stage", stageName(stage.getStage()));
                        stages.put(entry);
                    }
                    item.put("stages", stages);
                    sessions.put(item);
                }
                call.resolve(result);
            } catch (Throwable error) {
                result.put("error", describe(error));
                call.resolve(result);
            }
        });
    }

    /**
     * Heart-rate samples between {@code startMillis} and {@code endMillis}, as
     * {@code samples: [[unixSeconds, bpm], ...]} ascending. Empty when not permitted.
     * Like every Health Connect read, only allowed while the app is on screen.
     */
    @PluginMethod
    public void readHeartRate(PluginCall call) {
        JSObject result = new JSObject();
        JSArray samples = new JSArray();
        result.put("samples", samples);
        Long start = call.getLong("startMillis");
        Long end = call.getLong("endMillis");
        if (sdkStatus() != HealthConnectClient.SDK_AVAILABLE || start == null || end == null || end <= start) {
            call.resolve(result);
            return;
        }
        final long startMillis = start;
        final long endMillis = end;

        worker.execute(() -> {
            try {
                HealthConnectClient client = HealthConnectClient.Companion.getOrCreate(getContext());
                String pageToken = null;
                do {
                    ReadRecordsRequest<HeartRateRecord> request =
                        new ReadRecordsRequest<>(
                            JvmClassMappingKt.getKotlinClass(HeartRateRecord.class),
                            TimeRangeFilter.between(
                                Instant.ofEpochMilli(startMillis), Instant.ofEpochMilli(endMillis)),
                            Collections.emptySet(),
                            true,
                            1000,
                            pageToken);
                    @SuppressWarnings("unchecked")
                    ReadRecordsResponse<HeartRateRecord> response =
                        (ReadRecordsResponse<HeartRateRecord>)
                            runBlocking(continuation -> client.readRecords(request, cast(continuation)));
                    for (HeartRateRecord record : response.getRecords()) {
                        for (HeartRateRecord.Sample sample : record.getSamples()) {
                            long t = sample.getTime().toEpochMilli();
                            if (t < startMillis || t > endMillis) continue;
                            JSArray pair = new JSArray();
                            pair.put(t / 1000);
                            pair.put(sample.getBeatsPerMinute());
                            samples.put(pair);
                        }
                    }
                    pageToken = response.getPageToken();
                } while (pageToken != null && !pageToken.isEmpty());
                call.resolve(result);
            } catch (Throwable error) {
                result.put("error", describe(error));
                call.resolve(result);
            }
        });
    }

    private static String stageName(int stage) {
        if (stage == SleepSessionRecord.STAGE_TYPE_AWAKE
            || stage == SleepSessionRecord.STAGE_TYPE_AWAKE_IN_BED
            || stage == SleepSessionRecord.STAGE_TYPE_OUT_OF_BED) return "AWAKE";
        if (stage == SleepSessionRecord.STAGE_TYPE_LIGHT) return "LIGHT";
        if (stage == SleepSessionRecord.STAGE_TYPE_DEEP) return "DEEP";
        if (stage == SleepSessionRecord.STAGE_TYPE_REM) return "REM";
        return "SLEEPING"; // asleep, stage not given
    }

    @PluginMethod
    public void openHealthConnectSettings(PluginCall call) {
        try {
            Intent intent = new Intent("androidx.health.ACTION_HEALTH_CONNECT_SETTINGS");
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            try {
                Intent fallback = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                fallback.setData(Uri.parse("package:" + getContext().getPackageName()));
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(fallback);
                call.resolve();
            } catch (Exception secondError) {
                call.reject("Could not open Health Connect settings: " + secondError.getMessage());
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        worker.shutdownNow();
        super.handleOnDestroy();
    }

    /* ------------------------------------------------------------------ */
    /* Suspend bridging                                                    */
    /* ------------------------------------------------------------------ */

    private interface SuspendBlock {
        Object run(Continuation<Object> continuation) throws Exception;
    }

    @SuppressWarnings("unchecked")
    private static <T> Continuation<T> cast(Continuation<?> continuation) {
        return (Continuation<T>) continuation;
    }

    /**
     * Calls a Kotlin suspend function and blocks until it completes.
     *
     * `kotlinx.coroutines` is on the runtime classpath (pulled in through
     * androidx) but not necessarily exposed for compilation here, so the entry
     * point is resolved reflectively. Must never be called on the UI thread.
     */
    @SuppressWarnings("unchecked")
    private Object runBlocking(SuspendBlock block) throws Exception {
        Class<?> builders = Class.forName("kotlinx.coroutines.BuildersKt");
        java.lang.reflect.Method runBlocking =
            builders.getMethod("runBlocking", CoroutineContext.class, Function2.class);

        Function2<CoroutineContext, Continuation<Object>, Object> callback =
            new Function2<CoroutineContext, Continuation<Object>, Object>() {
                @Override
                public Object invoke(CoroutineContext context, Continuation<Object> continuation) {
                    try {
                        return block.run(continuation);
                    } catch (RuntimeException runtime) {
                        throw runtime;
                    } catch (Exception checked) {
                        throw new RuntimeException(checked);
                    }
                }
            };

        return runBlocking.invoke(null, EmptyCoroutineContext.INSTANCE, callback);
    }

    private static int stageType(String stage) {
        String normalised = stage == null ? "" : stage.trim().toUpperCase();
        switch (normalised) {
            case "AWAKE":
                return SleepSessionRecord.STAGE_TYPE_AWAKE;
            case "DEEP":
                return SleepSessionRecord.STAGE_TYPE_DEEP;
            case "REM":
                return SleepSessionRecord.STAGE_TYPE_REM;
            case "LIGHT":
            default:
                return SleepSessionRecord.STAGE_TYPE_LIGHT;
        }
    }

    private static String describe(Throwable error) {
        Throwable cause = error;
        while (cause.getCause() != null && cause.getCause() != cause) cause = cause.getCause();
        String message = cause.getMessage();
        return message == null ? cause.getClass().getSimpleName() : message;
    }
}
