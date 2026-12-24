import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { todayIso } from "@/lib/format";
import { PersonMonth } from "./Attendance";

export default function AttendanceDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const [search, setSearch] = useSearchParams();
  const month = search.get("month") || todayIso().slice(0, 7);
  const back = `/teams/attendance?tab=month&month=${month}`;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo={back} backLabel="Attendance" code="TM-05">
      <PersonMonth key={id} id={id} month={month} onClose={() => navigate(back)} onMonthChange={(value) => { const next = new URLSearchParams(search); next.set("month", value); setSearch(next, { replace: true }); }} />
    </RecordRoute>
  );
}
