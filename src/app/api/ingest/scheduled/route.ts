import { handleSchedule } from "@vercel/schedules";
import { recordTodaysCall } from "@/lib/coach/detectors/record";
import { runIngest } from "@/lib/ingest/run";
import { adminClient } from "@/lib/supabase/admin";
import { localToday } from "@/lib/time";
import { sendBedtimePush } from "@/lib/push";

export const maxDuration = 300;

// Private: only Vercel's scheduler can invoke this function (schedule/v1beta trigger in vercel.json).
export const POST = handleSchedule(async (metadata) => {
  // The evening schedule only sends the opt-in bedtime notification (ADR-058); it never ingests.
  if (metadata.name === "bedtime-push") {
    console.log(JSON.stringify({ schedule: metadata.name, executionId: metadata.executionId, result: await sendBedtimePush(adminClient()) }));
    return;
  }
  const result = await runIngest(`schedule:${metadata.name}`);
  console.log(JSON.stringify({ schedule: metadata.name, executionId: metadata.executionId, ...result }));
  // Today's call (ADR-046), so Today has one even on a day the coach doesn't run. Never fails the ingest.
  const calls = await recordTodaysCall(adminClient(), result.ingested, localToday()).catch((e: unknown) => [String(e)]);
  if (calls.length) console.error("call record", calls);
});
