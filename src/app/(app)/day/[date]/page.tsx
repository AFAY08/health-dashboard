import { notFound } from "next/navigation";
import { DayView } from "@/components/day-view";
import { isDay } from "@/lib/time";
import { requireOwner } from "@/lib/supabase/server";

export default async function DayPage({ params }: PageProps<"/day/[date]">) {
  const { date } = await params;
  if (!isDay(date)) notFound();
  const { supabase } = await requireOwner();
  return (
    <main>
      <DayView db={supabase} day={date} />
    </main>
  );
}
