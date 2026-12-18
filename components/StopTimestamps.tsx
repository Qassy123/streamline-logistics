type StopTimes = { type?: string; enRouteAt?: string | null; arrivedAt?: string | null; completedAt?: string | null };
const time = (v: string) => new Date(v).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" });
export default function StopTimestamps({ stop }: { stop: StopTimes }) {
  return <dl className="mt-2 space-y-1 text-xs">
    {stop.enRouteAt && <div><dt className="inline font-semibold">En route: </dt><dd className="inline">{time(stop.enRouteAt)}</dd></div>}
    {stop.arrivedAt && <div><dt className="inline font-semibold">Arrived: </dt><dd className="inline">{time(stop.arrivedAt)}</dd></div>}
    {stop.completedAt && <div><dt className="inline font-semibold">{stop.type === "COLLECTION" ? "Goods collected: " : stop.type === "RETURN" ? "Return completed: " : "Delivered / completed: "}</dt><dd className="inline">{time(stop.completedAt)}</dd></div>}
  </dl>;
}
