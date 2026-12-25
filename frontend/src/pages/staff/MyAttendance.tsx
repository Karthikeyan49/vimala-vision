import PhoneAttendance from "@/pages/phone/PhoneAttendance";

/** The same four punches for office staff, on the browser of their own phone. */
export default function MyAttendance() { return <div className="mx-auto max-w-md"><PhoneAttendance base="/admin/hr/attendance" onChange={async () => undefined} /></div>; }
