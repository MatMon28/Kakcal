package com.kcalsync.app

import android.content.Context
import android.os.Build
import android.util.Log
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ExerciseSegment
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.TotalCaloriesBurnedRecord
import androidx.health.connect.client.records.metadata.DataOrigin
import androidx.health.connect.client.request.AggregateGroupByPeriodRequest
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.Period
import java.time.ZoneId
import java.util.PriorityQueue
import java.util.function.Consumer
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.reflect.KClass

/**
 * Read-only Health Connect helper. All Health Connect SDK calls are guarded for API >= 26
 * and executed on Dispatchers.IO.
 *
 * Uses Health Connect's native aggregation engine (never raw DistanceRecord summation) and groups
 * workouts by (local date, exerciseType) with overlapping-interval merging so duplicate sources
 * or repeated syncs never inflate totals or exceed Health Connect's request quota.
 */
object HealthConnectReader {
    private const val TAG = "KakcalHC"
    private const val MAX_NON_WALKING_AGG_CALLS = 24
    private const val WALKING_MAX_METERS_PER_STEP = 1.15
    private const val WALKING_FALLBACK_METERS_PER_STEP = 0.75
    private const val RUNNING_MAX_METERS_PER_STEP = 1.8
    private const val RUNNING_FALLBACK_METERS_PER_STEP = 1.1
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    internal data class DayInterval(
        val date: String,
        val startMs: Long,
        val endMs: Long,
    )

    internal data class DistanceSpan(
        val startMs: Long,
        val endMs: Long,
        val meters: Double,
        val origin: String = "",
    )

    internal data class SessionIntervalInput(
        val index: Int,
        val exerciseType: Int,
        val startMs: Long,
        val endMs: Long,
        val origin: String = "",
    )

    internal data class ClaimedSessionResult(
        val acceptedIndices: Set<Int>,
        val intervalsBySession: Map<Int, List<Pair<Long, Long>>>,
        val globalClaimed: List<Pair<Long, Long>>,
    )

    private data class RateSegment(
        val startMs: Long,
        val endMs: Long,
        val ratePerMs: Double,
    )

    @JvmStatic
    val READ_PERMISSIONS: Set<String> = setOf(
        HealthPermission.getReadPermission(ExerciseSessionRecord::class),
        HealthPermission.getReadPermission(StepsRecord::class),
        HealthPermission.getReadPermission(DistanceRecord::class),
        HealthPermission.getReadPermission(ActiveCaloriesBurnedRecord::class),
        HealthPermission.getReadPermission(TotalCaloriesBurnedRecord::class),
    )

    @JvmStatic
    fun getSettingsAction(): String = HealthConnectClient.ACTION_HEALTH_CONNECT_SETTINGS

    @JvmStatic
    fun getSdkStatusCode(context: Context): Int {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return HealthConnectClient.SDK_UNAVAILABLE
        }
        return HealthConnectClient.getSdkStatus(context)
    }

    @JvmStatic
    fun getStatus(
        context: Context,
        onSuccess: Consumer<JSONObject>,
        onError: Consumer<Throwable>,
    ) {
        scope.launch {
            try {
                val result = JSONObject()
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                    result.put("status", "unsupported")
                    result.put("granted", false)
                    onSuccess.accept(result)
                    return@launch
                }
                when (HealthConnectClient.getSdkStatus(context)) {
                    HealthConnectClient.SDK_UNAVAILABLE -> {
                        result.put("status", "unsupported")
                        result.put("granted", false)
                    }
                    HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> {
                        result.put("status", "needs_install")
                        result.put("granted", false)
                    }
                    HealthConnectClient.SDK_AVAILABLE -> {
                        val client = HealthConnectClient.getOrCreate(context)
                        val grantedPerms = client.permissionController.getGrantedPermissions()
                        val allGranted = grantedPerms.containsAll(READ_PERMISSIONS)
                        result.put("status", "available")
                        result.put("granted", allGranted)
                        result.put("grantedPermissions", JSONArray(grantedPerms.toList()))
                    }
                    else -> {
                        result.put("status", "unsupported")
                        result.put("granted", false)
                    }
                }
                onSuccess.accept(result)
            } catch (t: Throwable) {
                onError.accept(t)
            }
        }
    }

    @JvmStatic
    fun readMovement(
        context: Context,
        fromDateIso: String,
        toDateIso: String,
        onSuccess: Consumer<JSONObject>,
        onError: Consumer<Throwable>,
    ) {
        scope.launch {
            try {
                val result = JSONObject()
                val workoutsJson = JSONArray()
                val dailyJson = JSONArray()

                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
                    HealthConnectClient.getSdkStatus(context) != HealthConnectClient.SDK_AVAILABLE
                ) {
                    result.put("workouts", workoutsJson)
                    result.put("daily", dailyJson)
                    onSuccess.accept(result)
                    return@launch
                }

                val client = HealthConnectClient.getOrCreate(context)
                val granted = client.permissionController.getGrantedPermissions()
                val permExercise = HealthPermission.getReadPermission(ExerciseSessionRecord::class)
                val permSteps = HealthPermission.getReadPermission(StepsRecord::class)
                val permDistance = HealthPermission.getReadPermission(DistanceRecord::class)
                val permActiveCal = HealthPermission.getReadPermission(ActiveCaloriesBurnedRecord::class)
                val permTotalCal = HealthPermission.getReadPermission(TotalCaloriesBurnedRecord::class)

                if (granted.none { it in READ_PERMISSIONS }) {
                    Log.w(TAG, "No Health Connect read permissions granted")
                    result.put("workouts", workoutsJson)
                    result.put("daily", dailyJson)
                    onSuccess.accept(result)
                    return@launch
                }

                val zone = ZoneId.systemDefault()
                val fromDate = LocalDate.parse(fromDateIso)
                val toDate = LocalDate.parse(toDateIso)
                if (toDate.isBefore(fromDate)) {
                    result.put("workouts", workoutsJson)
                    result.put("daily", dailyJson)
                    onSuccess.accept(result)
                    return@launch
                }

                val nowInstant = Instant.now()
                val rangeStart = fromDate.atStartOfDay(zone).toInstant()
                val rawRangeEnd = toDate.plusDays(1).atStartOfDay(zone).toInstant()
                val rangeEnd = if (rawRangeEnd.isAfter(nowInstant)) nowInstant else rawRangeEnd

                // 1. Read ExerciseSessionRecords in [rangeStart, rangeEnd]
                val sessions = if (permExercise in granted && rangeEnd.isAfter(rangeStart)) {
                    readAllRecords(client, ExerciseSessionRecord::class, TimeRangeFilter.between(rangeStart, rangeEnd))
                } else {
                    emptyList()
                }

                // Walking sessions (EXERCISE_TYPE_WALKING) are combined with all-day walking into a single
                // daily Walking entry derived from Health Connect's deduplicated daily total (minus non-walking
                // workouts). That avoids both extra API calls and overlapping-walk double-counting.
                val walkingDurationByDay = mutableMapOf<String, Int>()
                val walkingIntervalsByDay = mutableMapOf<String, MutableList<Pair<Long, Long>>>()

                val validNonWalkingSessions = mutableListOf<ExerciseSessionRecord>()
                val nonWalkingInputs = mutableListOf<SessionIntervalInput>()

                for (session in sessions) {
                    val startMs = session.startTime.toEpochMilli()
                    val endMs = session.endTime.toEpochMilli()
                    if (endMs <= startMs) continue

                    if (session.exerciseType == ExerciseSessionRecord.EXERCISE_TYPE_WALKING) {
                        for (di in splitIntervalByLocalDay(startMs, endMs, zone)) {
                            walkingIntervalsByDay.getOrPut(di.date) { mutableListOf() }.add(di.startMs to di.endMs)
                        }
                    } else {
                        val idx = validNonWalkingSessions.size
                        validNonWalkingSessions.add(session)
                        nonWalkingInputs.add(
                            SessionIntervalInput(
                                index = idx,
                                exerciseType = session.exerciseType,
                                startMs = startMs,
                                endMs = endMs,
                                origin = session.metadata.dataOrigin.packageName,
                            )
                        )
                    }
                }

                // Build a global claimed-interval timeline across all non-walking sessions so overlapping
                // cross-type sessions (e.g. RUNNING + OTHER_WORKOUT) or overlapping WALKING sessions are
                // never aggregated twice into workouts or nonWalkMetersByDay.
                val claimedResult = claimNonWalkingIntervals(nonWalkingInputs)

                for ((dayStr, ivs) in walkingIntervalsByDay) {
                    val remaining = subtractIntervals(ivs, claimedResult.globalClaimed)
                    val mins = (remaining.sumOf { (s, e) -> e - s } / 60000.0).roundToInt()
                    if (mins > 0) walkingDurationByDay[dayStr] = mins
                }

                // Group accepted non-walking sessions by (startLocalDate, exerciseType)
                data class AcceptedSession(
                    val session: ExerciseSessionRecord,
                    val intervals: List<Pair<Long, Long>>,
                )
                val nonWalkingByGroup = linkedMapOf<Pair<String, Int>, MutableList<AcceptedSession>>()
                for (idx in claimedResult.acceptedIndices.sorted()) {
                    val session = validNonWalkingSessions[idx]
                    val ivs = claimedResult.intervalsBySession[idx].orEmpty()
                    if (ivs.isEmpty()) continue
                    val localDate = session.startTime.atZone(zone).toLocalDate().toString()
                    nonWalkingByGroup
                        .getOrPut(localDate to session.exerciseType) { mutableListOf() }
                        .add(AcceptedSession(session, ivs))
                }

                val workoutMetrics = buildSet {
                    if (permSteps in granted) add(StepsRecord.COUNT_TOTAL)
                    if (permDistance in granted) add(DistanceRecord.DISTANCE_TOTAL)
                    if (permActiveCal in granted) add(ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL)
                    if (permTotalCal in granted) add(TotalCaloriesBurnedRecord.ENERGY_TOTAL)
                }

                // Track per-day non-walking workout totals (split at local midnight) to subtract from the daily aggregate
                val nonWalkStepsByDay = mutableMapOf<String, Long>()
                val nonWalkMetersByDay = mutableMapOf<String, Double>()
                val nonWalkActiveKcalByDay = mutableMapOf<String, Double>()
                val nonWalkIntervalsByDay = mutableMapOf<String, MutableList<Pair<Long, Long>>>()
                val sessionDiagByDay = mutableMapOf<String, MutableList<String>>()
                var aggCallsUsed = 0

                for ((key, acceptedList) in nonWalkingByGroup) {
                    val (localDate, exerciseType) = key
                    val mergedIntervals = mergeIntervals(acceptedList.flatMap { it.intervals })
                    if (mergedIntervals.isEmpty()) continue

                    val earliestStartMs = mergedIntervals.first().first
                    val latestEndMs = mergedIntervals.last().second
                    val groupSessions = acceptedList.map { it.session }
                    val primarySession = groupSessions.maxByOrNull {
                        Duration.between(it.startTime, it.endTime).toMillis()
                    }
                    val preferredOrigin = primarySession?.metadata?.dataOrigin

                    // Subtract pause segments only when sessions do not overlap heavily
                    val pausedMs = groupSessions.sumOf { s ->
                        s.segments
                            .filter { it.segmentType == ExerciseSegment.EXERCISE_SEGMENT_TYPE_PAUSE }
                            .sumOf { Duration.between(it.startTime, it.endTime).toMillis().coerceAtLeast(0L) }
                    }
                    val mergedSpanMs = mergedIntervals.sumOf { (s, e) -> (e - s).coerceAtLeast(0L) }
                    val activeMs = (mergedSpanMs - min(pausedMs, mergedSpanMs / 2)).coerceAtLeast(0L)
                    val durationMin = (activeMs / 60000.0).roundToInt().coerceAtLeast(1)

                    var groupSteps = 0L
                    var groupMeters = 0.0
                    var groupActiveKcal = 0.0
                    var groupTotalKcal = 0.0
                    val metersAddedByDay = mutableMapOf<String, Double>()
                    var workoutNote = ""

                    if (workoutMetrics.isNotEmpty()) {
                        val dayIntervals = mergedIntervals.flatMap { (ivStart, ivEnd) ->
                            splitIntervalByLocalDay(ivStart, ivEnd, zone)
                        }
                        for (di in dayIntervals) {
                            nonWalkIntervalsByDay.getOrPut(di.date) { mutableListOf() }.add(di.startMs to di.endMs)
                            if (aggCallsUsed >= MAX_NON_WALKING_AGG_CALLS) continue
                            try {
                                aggCallsUsed++
                                val timeFilter = TimeRangeFilter.between(
                                    Instant.ofEpochMilli(di.startMs),
                                    Instant.ofEpochMilli(di.endMs),
                                )
                                val agg = client.aggregate(
                                    AggregateRequest(
                                        metrics = workoutMetrics,
                                        timeRangeFilter = timeFilter,
                                    )
                                )
                                val subSteps = agg[StepsRecord.COUNT_TOTAL] ?: 0L
                                var subMeters = agg[DistanceRecord.DISTANCE_TOTAL]?.inMeters ?: 0.0
                                val subActiveKcal = agg[ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL]?.inKilocalories ?: 0.0
                                val subTotalKcal = agg[TotalCaloriesBurnedRecord.ENERGY_TOTAL]?.inKilocalories ?: 0.0

                                // If multiple origins contributed to this workout window, prefer the session's
                                // own origin when it has distance > 0 to avoid summing staggered records.
                                if (permDistance in granted && agg.dataOrigins.size > 1 && preferredOrigin != null) {
                                    val originMeters = try {
                                        aggCallsUsed++
                                        client.aggregate(
                                            AggregateRequest(
                                                metrics = setOf(DistanceRecord.DISTANCE_TOTAL),
                                                timeRangeFilter = timeFilter,
                                                dataOriginFilter = setOf(preferredOrigin),
                                            )
                                        )[DistanceRecord.DISTANCE_TOTAL]?.inMeters ?: 0.0
                                    } catch (t: Throwable) {
                                        0.0
                                    }
                                    if (originMeters > 0.0 && originMeters.isFinite()) {
                                        subMeters = originMeters
                                        workoutNote = "origin=${preferredOrigin.packageName}"
                                    }
                                }

                                groupSteps += subSteps
                                groupMeters += subMeters
                                groupActiveKcal += subActiveKcal
                                groupTotalKcal += subTotalKcal

                                nonWalkStepsByDay[di.date] = (nonWalkStepsByDay[di.date] ?: 0L) + subSteps
                                nonWalkMetersByDay[di.date] = (nonWalkMetersByDay[di.date] ?: 0.0) + subMeters
                                nonWalkActiveKcalByDay[di.date] = (nonWalkActiveKcalByDay[di.date] ?: 0.0) + subActiveKcal
                                metersAddedByDay[di.date] = (metersAddedByDay[di.date] ?: 0.0) + subMeters
                            } catch (t: Throwable) {
                                Log.w(TAG, "Workout aggregate failed for ${di.date} type=$exerciseType", t)
                            }
                        }
                    }

                    // For step-based workouts (running/hiking) with > 100 steps and implausible stride (> 1.8 m/step),
                    // inspect raw DistanceRecords in this workout window to deduplicate overlapping records
                    // (even within the same DataOrigin) before falling back.
                    if (permDistance in granted &&
                        isStepBasedWorkout(exerciseType) &&
                        groupSteps > 100L &&
                        groupMeters > groupSteps * RUNNING_MAX_METERS_PER_STEP
                    ) {
                        val rawGroupMeters = groupMeters
                        val rawRecords = try {
                            readAllRecords(
                                client,
                                DistanceRecord::class,
                                TimeRangeFilter.between(
                                    Instant.ofEpochMilli(earliestStartMs),
                                    Instant.ofEpochMilli(latestEndMs),
                                ),
                                maxPages = 5,
                            )
                        } catch (t: Throwable) {
                            emptyList()
                        }
                        if (rawRecords.isNotEmpty()) {
                            val spans = rawRecords.map {
                                DistanceSpan(
                                    startMs = it.startTime.toEpochMilli(),
                                    endMs = it.endTime.toEpochMilli(),
                                    meters = it.distance.inMeters,
                                    origin = it.metadata.dataOrigin.packageName,
                                )
                            }
                            val dedupMeters = mergedIntervals.sumOf { (s, e) ->
                                deduplicateDistanceSpans(spans, s, e)
                            }
                            if (dedupMeters > 0.0 && dedupMeters < groupMeters) {
                                groupMeters = dedupMeters
                                workoutNote = "raw-dedup"
                            }
                        }
                        if (groupMeters > groupSteps * RUNNING_MAX_METERS_PER_STEP) {
                            groupMeters = groupSteps * RUNNING_FALLBACK_METERS_PER_STEP
                            workoutNote = "stride-fallback"
                        }
                        if (rawGroupMeters > 0.0 && groupMeters != rawGroupMeters) {
                            val ratio = groupMeters / rawGroupMeters
                            for ((dStr, added) in metersAddedByDay) {
                                val prev = nonWalkMetersByDay[dStr] ?: 0.0
                                nonWalkMetersByDay[dStr] = (prev - added + added * ratio).coerceAtLeast(0.0)
                            }
                        }
                    }

                    val startLocal = Instant.ofEpochMilli(earliestStartMs).atZone(zone).toLocalTime().toString().take(5)
                    val endLocal = Instant.ofEpochMilli(latestEndMs).atZone(zone).toLocalTime().toString().take(5)
                    val originPkg = preferredOrigin?.packageName ?: "?"
                    val noteSuffix = if (workoutNote.isNotEmpty()) "[$workoutNote]" else ""
                    sessionDiagByDay.getOrPut(localDate) { mutableListOf() }.add(
                        "type=$exerciseType($originPkg $startLocal..$endLocal ${groupMeters.roundToInt()}m/${groupSteps}st)$noteSuffix"
                    )

                    val distanceKm = groupMeters / 1000.0
                    val caloriesBurned = when {
                        groupActiveKcal > 0.0 -> groupActiveKcal
                        groupTotalKcal > 0.0 -> groupTotalKcal
                        else -> 0.0
                    }
                    val title = groupSessions.firstNotNullOfOrNull { it.title?.takeIf { t -> t.isNotBlank() } }

                    val item = JSONObject().apply {
                        put("externalId", "hc-type:$localDate:ex:$exerciseType")
                        put("date", localDate)
                        put("timestamp", Instant.ofEpochMilli(earliestStartMs).toString())
                        put("exerciseType", exerciseType)
                        if (title != null) put("title", title)
                        put("durationMin", durationMin)
                        if (distanceKm > 0.0 && distanceKm.isFinite()) {
                            put("distanceKm", (distanceKm * 100.0).roundToInt() / 100.0)
                        }
                        put("caloriesBurned", if (caloriesBurned.isFinite()) caloriesBurned.roundToInt() else 0)
                        put("startEpochMs", earliestStartMs)
                        put("endEpochMs", latestEndMs)
                    }
                    workoutsJson.put(item)
                }

                // 2. Single AggregateGroupByPeriod call for all 7 days' deduplicated walking / daily movement
                val dailyMetrics = buildSet {
                    if (permSteps in granted) add(StepsRecord.COUNT_TOTAL)
                    if (permDistance in granted) add(DistanceRecord.DISTANCE_TOTAL)
                    if (permActiveCal in granted) add(ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL)
                }

                if (dailyMetrics.isNotEmpty()) {
                    val localStart = fromDate.atStartOfDay()
                    val nowLocal = LocalDateTime.ofInstant(nowInstant, zone)
                    val rawLocalEnd = toDate.plusDays(1).atStartOfDay()
                    val localEnd = if (rawLocalEnd.isAfter(nowLocal)) nowLocal else rawLocalEnd

                    if (localEnd.isAfter(localStart)) {
                        val buckets = client.aggregateGroupByPeriod(
                            AggregateGroupByPeriodRequest(
                                metrics = dailyMetrics,
                                timeRangeFilter = TimeRangeFilter.between(localStart, localEnd),
                                timeRangeSlicer = Period.ofDays(1),
                            )
                        )
                        for (bucket in buckets) {
                            val dayStr = bucket.startTime.toLocalDate().toString()
                            val totalSteps = bucket.result[StepsRecord.COUNT_TOTAL] ?: 0L
                            val totalMeters = bucket.result[DistanceRecord.DISTANCE_TOTAL]?.inMeters ?: 0.0
                            val totalActiveKcal = bucket.result[ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL]?.inKilocalories ?: 0.0

                            val origins = bucket.result.dataOrigins
                            val nonWalkMeters = nonWalkMetersByDay[dayStr] ?: 0.0
                            val dayNonWalkIntervals = mergeIntervals(nonWalkIntervalsByDay[dayStr].orEmpty())
                            val walkSteps = (totalSteps - (nonWalkStepsByDay[dayStr] ?: 0L)).coerceAtLeast(0L)
                            var walkMeters = (totalMeters - nonWalkMeters).coerceAtLeast(0.0)
                            var diagNote = "ok"

                            if (permDistance in granted &&
                                walkSteps > 100L &&
                                walkMeters > walkSteps * WALKING_MAX_METERS_PER_STEP
                            ) {
                                // 1. If multiple origins contributed, subtract each origin's own non-walk distance
                                // from that origin's daily total before picking the most plausible origin.
                                if (origins.size > 1) {
                                    val resolved = resolveBestOriginWalkDistance(
                                        client = client,
                                        start = bucket.startTime,
                                        end = bucket.endTime,
                                        origins = origins,
                                        nonWalkIntervals = dayNonWalkIntervals,
                                        expectedWalkMeters = walkSteps * WALKING_FALLBACK_METERS_PER_STEP,
                                    )
                                    if (resolved != null && resolved.second < walkMeters) {
                                        walkMeters = resolved.second
                                        diagNote = "origin-dedup(${resolved.first})"
                                    }
                                }

                                // 2. If still implausible (> 1.15 m/step), inspect raw DistanceRecords for this
                                // single day (excluding non-walking workout intervals) and deduplicate overlaps.
                                if (walkMeters > walkSteps * WALKING_MAX_METERS_PER_STEP) {
                                    val dayStartMs = bucket.startTime.atZone(zone).toInstant().toEpochMilli()
                                    val dayEndMs = bucket.endTime.atZone(zone).toInstant().toEpochMilli()
                                    val rawRecords = try {
                                        readAllRecords(
                                            client,
                                            DistanceRecord::class,
                                            TimeRangeFilter.between(bucket.startTime, bucket.endTime),
                                            maxPages = 5,
                                        )
                                    } catch (t: Throwable) {
                                        emptyList()
                                    }
                                    if (rawRecords.isNotEmpty()) {
                                        val spans = rawRecords.map {
                                            DistanceSpan(
                                                startMs = it.startTime.toEpochMilli(),
                                                endMs = it.endTime.toEpochMilli(),
                                                meters = it.distance.inMeters,
                                                origin = it.metadata.dataOrigin.packageName,
                                            )
                                        }
                                        val dedupWalkMeters = deduplicateDistanceSpans(
                                            spans = spans,
                                            windowStartMs = dayStartMs,
                                            windowEndMs = dayEndMs,
                                            excludedIntervals = dayNonWalkIntervals,
                                        )
                                        if (dedupWalkMeters > 0.0 && dedupWalkMeters < walkMeters) {
                                            walkMeters = dedupWalkMeters
                                            diagNote = "raw-dedup"
                                        }
                                    }
                                }

                                // 3. If still implausible after origin + raw deduplication, fall back to stride estimate.
                                if (walkMeters > walkSteps * WALKING_MAX_METERS_PER_STEP) {
                                    walkMeters = walkSteps * WALKING_FALLBACK_METERS_PER_STEP
                                    diagNote = "stride-fallback"
                                }
                            }

                            val activeKcal = (totalActiveKcal - (nonWalkActiveKcalByDay[dayStr] ?: 0.0)).coerceAtLeast(0.0)
                            val distanceKm = if (walkMeters.isFinite()) {
                                (walkMeters / 1000.0 * 100.0).roundToInt() / 100.0
                            } else {
                                0.0
                            }
                            val caloriesRounded = if (activeKcal.isFinite()) activeKcal.roundToInt() else 0
                            val walkMins = walkingDurationByDay[dayStr]

                            val sessionsSummary = sessionDiagByDay[dayStr]?.joinToString("; ") ?: "none"
                            Log.d(
                                TAG,
                                "Day $dayStr: sessions=[$sessionsSummary] dailyBucket(totalM=${totalMeters.roundToInt()}, totalSteps=$totalSteps, origins=${origins.map { it.packageName }}) nonWalkM=${nonWalkMeters.roundToInt()} walkSteps=$walkSteps finalWalkM=${walkMeters.roundToInt()} note=$diagNote"
                            )

                            if (walkSteps > 0L || distanceKm > 0.0 || caloriesRounded > 0 || (walkMins != null && walkMins > 0)) {
                                val dailyItem = JSONObject().apply {
                                    put("externalId", "hc-daily:$dayStr")
                                    put("date", dayStr)
                                    put("steps", walkSteps)
                                    if (distanceKm > 0.0) put("distanceKm", distanceKm)
                                    if (walkMins != null && walkMins > 0) put("durationMin", walkMins)
                                    put("caloriesBurned", caloriesRounded)
                                }
                                dailyJson.put(dailyItem)
                            }
                        }
                    }
                }

                Log.d(TAG, "Read ${workoutsJson.length()} grouped workouts and ${dailyJson.length()} daily walking entries for $fromDateIso..$toDateIso")
                result.put("workouts", workoutsJson)
                result.put("daily", dailyJson)
                onSuccess.accept(result)
            } catch (t: Throwable) {
                Log.e(TAG, "readMovement failed", t)
                onError.accept(t)
            }
        }
    }

    /**
     * When multiple apps contribute DistanceRecords for the same day and walking distance is
     * implausible relative to steps, subtract each origin's own non-walking workout distance from
     * that origin's daily total and pick the single origin whose walking distance is most plausible.
     */
    private suspend fun resolveBestOriginWalkDistance(
        client: HealthConnectClient,
        start: LocalDateTime,
        end: LocalDateTime,
        origins: Set<DataOrigin>,
        nonWalkIntervals: List<Pair<Long, Long>>,
        expectedWalkMeters: Double,
    ): Pair<String, Double>? {
        var bestOriginName: String? = null
        var bestWalkMeters: Double? = null
        var bestDiff = Double.MAX_VALUE
        for (origin in origins.take(4)) {
            try {
                val originFilter = setOf(origin)
                val dayAgg = client.aggregate(
                    AggregateRequest(
                        metrics = setOf(DistanceRecord.DISTANCE_TOTAL),
                        timeRangeFilter = TimeRangeFilter.between(start, end),
                        dataOriginFilter = originFilter,
                    )
                )
                val originTotalMeters = dayAgg[DistanceRecord.DISTANCE_TOTAL]?.inMeters ?: 0.0
                if (originTotalMeters <= 0.0 || !originTotalMeters.isFinite()) continue

                var originNonWalkMeters = 0.0
                for ((ivStart, ivEnd) in nonWalkIntervals) {
                    val ivAgg = client.aggregate(
                        AggregateRequest(
                            metrics = setOf(DistanceRecord.DISTANCE_TOTAL),
                            timeRangeFilter = TimeRangeFilter.between(
                                Instant.ofEpochMilli(ivStart),
                                Instant.ofEpochMilli(ivEnd),
                            ),
                            dataOriginFilter = originFilter,
                        )
                    )
                    originNonWalkMeters += ivAgg[DistanceRecord.DISTANCE_TOTAL]?.inMeters ?: 0.0
                }

                val originWalkMeters = (originTotalMeters - originNonWalkMeters).coerceAtLeast(0.0)
                if (originWalkMeters > 0.0 && originWalkMeters.isFinite()) {
                    val diff = abs(originWalkMeters - expectedWalkMeters)
                    if (diff < bestDiff) {
                        bestDiff = diff
                        bestOriginName = origin.packageName
                        bestWalkMeters = originWalkMeters
                    }
                }
            } catch (t: Throwable) {
                Log.w(TAG, "Origin distance probe failed for ${origin.packageName}", t)
            }
        }
        return if (bestOriginName != null && bestWalkMeters != null) {
            bestOriginName to bestWalkMeters
        } else {
            null
        }
    }

    private suspend fun <T : Record> readAllRecords(
        client: HealthConnectClient,
        recordType: KClass<T>,
        filter: TimeRangeFilter,
        maxPages: Int = 5,
    ): List<T> {
        val out = mutableListOf<T>()
        var pageToken: String? = null
        var pages = 0
        do {
            val response = client.readRecords(
                ReadRecordsRequest(
                    recordType = recordType,
                    timeRangeFilter = filter,
                    pageToken = pageToken,
                )
            )
            out.addAll(response.records)
            pageToken = response.pageToken
            pages++
        } while (pageToken != null && pages < maxPages)
        return out
    }

    /** Merges overlapping or adjacent [start, end] millisecond intervals. */
    internal fun mergeIntervals(intervals: List<Pair<Long, Long>>): List<Pair<Long, Long>> {
        val sorted = intervals.filter { (s, e) -> e > s }.sortedBy { it.first }
        if (sorted.isEmpty()) return emptyList()
        val merged = mutableListOf<Pair<Long, Long>>()
        for (iv in sorted) {
            if (merged.isEmpty() || iv.first > merged.last().second) {
                merged.add(iv)
            } else {
                val last = merged.removeAt(merged.lastIndex)
                merged.add(last.first to max(last.second, iv.second))
            }
        }
        return merged
    }

    /** Returns true only for step-based exercise types where stride-based distance sanity checks apply. */
    internal fun isStepBasedWorkout(exerciseType: Int): Boolean {
        return exerciseType == ExerciseSessionRecord.EXERCISE_TYPE_RUNNING ||
            exerciseType == ExerciseSessionRecord.EXERCISE_TYPE_RUNNING_TREADMILL ||
            exerciseType == ExerciseSessionRecord.EXERCISE_TYPE_HIKING ||
            exerciseType == ExerciseSessionRecord.EXERCISE_TYPE_WALKING
    }

    /**
     * Builds a global claimed-interval timeline across non-walking sessions, preferring specific
     * exercise types over EXERCISE_TYPE_OTHER_WORKOUT (0) and longer sessions over overlapping duplicates.
     */
    internal fun claimNonWalkingIntervals(sessions: List<SessionIntervalInput>): ClaimedSessionResult {
        val sorted = sessions.sortedWith(
            compareBy<SessionIntervalInput>(
                { it.exerciseType == ExerciseSessionRecord.EXERCISE_TYPE_OTHER_WORKOUT },
                { -(it.endMs - it.startMs) },
                { it.startMs },
                { it.exerciseType },
                { it.index },
            )
        )
        var globalClaimed = emptyList<Pair<Long, Long>>()
        val acceptedIndices = mutableSetOf<Int>()
        val intervalsBySession = mutableMapOf<Int, List<Pair<Long, Long>>>()

        for (s in sorted) {
            if (s.endMs <= s.startMs) continue
            val unclaimed = subtractIntervals(listOf(s.startMs to s.endMs), globalClaimed)
            if (unclaimed.isNotEmpty()) {
                acceptedIndices.add(s.index)
                intervalsBySession[s.index] = unclaimed
                globalClaimed = mergeIntervals(globalClaimed + unclaimed)
            }
        }
        return ClaimedSessionResult(acceptedIndices, intervalsBySession, globalClaimed)
    }

    /** Subtracts [claimed] intervals from [intervals], returning non-overlapping remaining spans. */
    internal fun subtractIntervals(
        intervals: List<Pair<Long, Long>>,
        claimed: List<Pair<Long, Long>>,
    ): List<Pair<Long, Long>> {
        val cleanIntervals = mergeIntervals(intervals)
        if (cleanIntervals.isEmpty()) return emptyList()
        val cleanClaimed = mergeIntervals(claimed)
        if (cleanClaimed.isEmpty()) return cleanIntervals

        val out = mutableListOf<Pair<Long, Long>>()
        var cIdx = 0
        for ((s, e) in cleanIntervals) {
            var cur = s
            while (cIdx < cleanClaimed.size && cleanClaimed[cIdx].second <= cur) {
                cIdx++
            }
            var scan = cIdx
            while (scan < cleanClaimed.size && cleanClaimed[scan].first < e) {
                val (cs, ce) = cleanClaimed[scan]
                if (cs > cur) {
                    out.add(cur to min(cs, e))
                }
                cur = max(cur, ce)
                if (cur >= e) break
                scan++
            }
            if (cur < e) {
                out.add(cur to e)
            }
        }
        return out
    }

    /** Splits [startMs, endMs] at local midnight boundaries in [zone]. */
    internal fun splitIntervalByLocalDay(
        startMs: Long,
        endMs: Long,
        zone: ZoneId,
    ): List<DayInterval> {
        if (endMs <= startMs) return emptyList()
        val out = mutableListOf<DayInterval>()
        var cur = startMs
        while (cur < endMs) {
            val localDate = Instant.ofEpochMilli(cur).atZone(zone).toLocalDate()
            val nextMidnightMs = localDate.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
            val segEnd = min(endMs, nextMidnightMs)
            if (segEnd > cur) {
                out.add(DayInterval(localDate.toString(), cur, segEnd))
            }
            cur = segEnd
        }
        return out
    }

    /**
     * Deduplicates overlapping DistanceSpans within [windowStartMs, windowEndMs] (excluding
     * [excludedIntervals]) by taking the maximum distance rate across active overlapping spans
     * on each elementary time slice.
     */
    internal fun deduplicateDistanceSpans(
        spans: List<DistanceSpan>,
        windowStartMs: Long,
        windowEndMs: Long,
        excludedIntervals: List<Pair<Long, Long>> = emptyList(),
    ): Double {
        if (windowEndMs <= windowStartMs || spans.isEmpty()) return 0.0
        val cleanExcluded = mergeIntervals(excludedIntervals)
        val segments = mutableListOf<RateSegment>()

        for (span in spans) {
            if (!span.meters.isFinite() || span.meters <= 0.0) continue
            val durationMs = span.endMs - span.startMs
            if (durationMs <= 0L) continue
            val cs = max(span.startMs, windowStartMs)
            val ce = min(span.endMs, windowEndMs)
            if (ce <= cs) continue
            val rate = span.meters / durationMs.toDouble()
            val remaining = subtractIntervals(listOf(cs to ce), cleanExcluded)
            for ((rs, re) in remaining) {
                segments.add(RateSegment(rs, re, rate))
            }
        }

        if (segments.isEmpty()) return 0.0
        segments.sortBy { it.startMs }

        val active = PriorityQueue<RateSegment>(compareBy { it.endMs })
        var idx = 0
        var curT = segments[0].startMs
        var totalMeters = 0.0

        while (idx < segments.size || active.isNotEmpty()) {
            if (active.isEmpty()) {
                curT = segments[idx].startMs
            }
            while (idx < segments.size && segments[idx].startMs <= curT) {
                active.add(segments[idx])
                idx++
            }
            val nextStart = if (idx < segments.size) segments[idx].startMs else Long.MAX_VALUE
            val nextEnd = active.peek()?.endMs ?: Long.MAX_VALUE
            val nextT = min(nextStart, nextEnd)
            if (nextT > curT) {
                var maxRate = 0.0
                for (seg in active) {
                    if (seg.ratePerMs > maxRate) maxRate = seg.ratePerMs
                }
                totalMeters += maxRate * (nextT - curT).toDouble()
                curT = nextT
            }
            while (active.isNotEmpty() && active.peek()!!.endMs <= curT) {
                active.poll()
            }
        }
        return totalMeters
    }
}
