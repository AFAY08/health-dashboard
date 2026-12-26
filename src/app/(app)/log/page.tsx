import { redirect } from "next/navigation";

/** The Log tab is retired (ADR-098): its one page left is the workout logger. */
export default function LogPage() {
  redirect("/log/workout");
}
