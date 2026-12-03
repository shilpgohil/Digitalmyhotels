export interface AssistantTraceStep {
  agent: string;
  step?: string;
  label: string;
  status: "running" | "done" | "error";
  ms?: number;
  duration_ms?: number;
}

export interface RoomCardItem {
  room_id: string;
  room_number: string;
  room_type?: string | null;
  floor?: string | null;
  rate: string;
  hourly_rate?: string | null;
  status: string;
  bucket: string;
  deep_link: string;
}

export interface FolioSummaryData {
  booking_id: string;
  booking_number: string;
  guest_name: string;
  rooms: string;
  final_total: string;
  effective_paid: string;
  due: string;
  refund: string;
  gst_amount: string;
  late_fee: string;
  deep_link: string;
}

export interface OpsSnapshotMetric {
  label: string;
  value: string;
}

export interface OpsSnapshotData {
  metrics: OpsSnapshotMetric[];
  deep_link?: string;
}

export interface BookingCardItem {
  booking_id: string;
  booking_number: string;
  guest_name: string;
  rooms: string;
  check_out_date: string;
  due_amount: string;
  payment_status: string;
  deep_link: string;
}

export type AssistantCard =
  | { kind: "room_carousel"; title: string; data: { items: RoomCardItem[] } }
  | { kind: "folio_summary"; title: string; data: FolioSummaryData }
  | { kind: "ops_snapshot"; title: string; data: OpsSnapshotData }
  | { kind: "bookings_list"; title: string; data: { items: BookingCardItem[] } };

export interface AssistantThreadOut {
  id: string;
  title: string;
  last_message_at: string;
  created_at: string;
}

export interface AssistantMessageOut {
  id: string;
  role: "user" | "assistant";
  content: string;
  cards_json?: AssistantCard[] | null;
  trace_json?: AssistantTraceStep[] | null;
  suggestions_json?: string[] | null;
  created_at: string;
}

export interface AssistantThreadDetailOut {
  thread: AssistantThreadOut;
  messages: AssistantMessageOut[];
}

export interface AssistantUiMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  cards: AssistantCard[];
  traces: AssistantTraceStep[];
  suggestions: string[];
  streaming?: boolean;
}
