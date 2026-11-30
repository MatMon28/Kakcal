package com.kcalsync.app

import androidx.health.connect.client.records.ExerciseSessionRecord
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDateTime
import java.time.ZoneId

class HealthConnectReaderTest {

    @Test
    fun claimNonWalkingIntervals_prefersSpecificTypesAndLongerSessions() {
        val t0 = 1_700_000_000_000L
        val m = 60_000L
        val sessions = listOf(
            // 0: Generic OTHER_WORKOUT covering 0..45m
            HealthConnectReader.SessionIntervalInput(
                index = 0,
                exerciseType = ExerciseSessionRecord.EXERCISE_TYPE_OTHER_WORKOUT,
                startMs = t0,
                endMs = t0 + 45 * m,
                origin = "com.watch.app",
            ),
            // 1: Specific RUNNING covering 0..40m (wins over OTHER_WORKOUT)
            HealthConnectReader.SessionIntervalInput(
                index = 1,
                exerciseType = ExerciseSessionRecord.EXERCISE_TYPE_RUNNING,
                startMs = t0,
                endMs = t0 + 40 * m,
                origin = "com.run.app",
            ),
            // 2: Overlapping RUNNING_TREADMILL 10..30m (completely covered by RUNNING -> excluded)
            HealthConnectReader.SessionIntervalInput(
                index = 2,
                exerciseType = ExerciseSessionRecord.EXERCISE_TYPE_RUNNING_TREADMILL,
                startMs = t0 + 10 * m,
                endMs = t0 + 30 * m,
                origin = "com.treadmill.app",
            ),
        )

        val result = HealthConnectReader.claimNonWalkingIntervals(sessions)
        assertTrue(result.acceptedIndices.contains(1))
        assertFalse(result.acceptedIndices.contains(2))
        // OTHER_WORKOUT only retains the uncovered tail 40..45m
        assertEquals(listOf(t0 + 40 * m to t0 + 45 * m), result.intervalsBySession[0])
        assertEquals(listOf(t0 to t0 + 45 * m), result.globalClaimed)

        // Walking session 0..60m minus globalClaimed leaves 45..60m (15m)
        val remainingWalk = HealthConnectReader.subtractIntervals(
            listOf(t0 to t0 + 60 * m),
            result.globalClaimed,
        )
        assertEquals(listOf(t0 + 45 * m to t0 + 60 * m), remainingWalk)
    }

    @Test
    fun splitIntervalByLocalDay_splitsCrossMidnightWorkoutAtLocalMidnight() {
        val zone = ZoneId.of("UTC")
        val startMs = LocalDateTime.of(2026, 11, 28, 23, 30).atZone(zone).toInstant().toEpochMilli()
        val endMs = LocalDateTime.of(2026, 11, 29, 0, 30).atZone(zone).toInstant().toEpochMilli()

        val parts = HealthConnectReader.splitIntervalByLocalDay(startMs, endMs, zone)
        assertEquals(2, parts.size)
        assertEquals("2026-11-28", parts[0].date)
        assertEquals(30 * 60_000L, parts[0].endMs - parts[0].startMs)
        assertEquals("2026-11-29", parts[1].date)
        assertEquals(30 * 60_000L, parts[1].endMs - parts[1].startMs)
    }

    @Test
    fun deduplicateDistanceSpans_deduplicatesOverlappingSameOriginAndExcludesWorkouts() {
        val t0 = 1_700_000_000_000L
        val m = 60_000L

        // Single-origin overlapping DistanceRecords during a walk + a running workout 0..30m
        val spans = listOf(
            // Running workout 0..30m: 5000m (duplicated by same origin)
            HealthConnectReader.DistanceSpan(t0, t0 + 30 * m, 5000.0, "com.app"),
            HealthConnectReader.DistanceSpan(t0, t0 + 30 * m, 5000.0, "com.app"),
            // Walking 60..80m: 1500m, plus overlapping 70..90m: 1500m -> total should be 2250m
            HealthConnectReader.DistanceSpan(t0 + 60 * m, t0 + 80 * m, 1500.0, "com.app"),
            HealthConnectReader.DistanceSpan(t0 + 70 * m, t0 + 90 * m, 1500.0, "com.app"),
        )

        // Workout window 0..30m deduplicates to 5000m instead of 10000m
        val runMeters = HealthConnectReader.deduplicateDistanceSpans(spans, t0, t0 + 30 * m)
        assertEquals(5000.0, runMeters, 0.01)

        // Daily walking window 0..120m excluding workout 0..30m deduplicates to 2250m
        val walkMeters = HealthConnectReader.deduplicateDistanceSpans(
            spans = spans,
            windowStartMs = t0,
            windowEndMs = t0 + 120 * m,
            excludedIntervals = listOf(t0 to t0 + 30 * m),
        )
        assertEquals(2250.0, walkMeters, 0.01)
    }

    @Test
    fun isStepBasedWorkout_excludesNonStepSports() {
        assertTrue(HealthConnectReader.isStepBasedWorkout(ExerciseSessionRecord.EXERCISE_TYPE_RUNNING))
        assertTrue(HealthConnectReader.isStepBasedWorkout(ExerciseSessionRecord.EXERCISE_TYPE_RUNNING_TREADMILL))
        assertTrue(HealthConnectReader.isStepBasedWorkout(ExerciseSessionRecord.EXERCISE_TYPE_HIKING))
        assertTrue(HealthConnectReader.isStepBasedWorkout(ExerciseSessionRecord.EXERCISE_TYPE_WALKING))

        assertFalse(HealthConnectReader.isStepBasedWorkout(ExerciseSessionRecord.EXERCISE_TYPE_BIKING))
        assertFalse(HealthConnectReader.isStepBasedWorkout(ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_POOL))
        assertFalse(HealthConnectReader.isStepBasedWorkout(ExerciseSessionRecord.EXERCISE_TYPE_ROWING))
        assertFalse(HealthConnectReader.isStepBasedWorkout(ExerciseSessionRecord.EXERCISE_TYPE_OTHER_WORKOUT))
    }
}
