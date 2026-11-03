export const TASKBOARD_COLORS = [
  "#0A4FE8",
  "#040B37",
  "#7C3AED",
  "#0F9F6E",
  "#EA580C",
  "#DB2777",
] as const;

export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export interface TaskboardMember {
  id: string;
  full_name: string;
  avatar_url: string | null;
  role_title: string | null;
  department: string | null;
  departments?: string[];
  board_role?: "owner" | "editor" | "viewer";
}

export interface TaskboardAttachment {
  id: string;
  task_id: string;
  kind: "upload" | "external" | "cdoc" | "brand_brief";
  title: string;
  url: string;
  mime_type: string | null;
  size_bytes: number | null;
  created_at: string;
}

export interface TaskboardDocumentOption {
  id: string;
  kind: "cdoc" | "brand_brief";
  title: string;
  subtitle: string | null;
  url: string;
}

export interface TaskboardComment {
  id: string;
  task_id: string;
  author_kind: "admin" | "team";
  author_id: string;
  author_name: string | null;
  body: string;
  created_at: string;
}

export interface TaskboardTask {
  id: string;
  board_id: string;
  list_id: string;
  title: string;
  notes: string | null;
  priority: TaskPriority;
  due_at: string | null;
  position: number;
  completed_at: string | null;
  /** Status of the delivery raised from this task, if there is one. */
  delivery_status?: string | null;
  created_at: string;
  updated_at: string;
  created_by_kind: "admin" | "team" | null;
  created_by_id: string | null;
  created_by_name: string | null;
  completed_by_kind: "admin" | "team" | null;
  completed_by_id: string | null;
  completed_by_name: string | null;
  /** Set while work handed in by someone else waits on the person who raised it. */
  review_state: "submitted" | "in_review" | "changes_requested" | null;
  submitted_at: string | null;
  submitted_by_kind: "admin" | "team" | null;
  submitted_by_id: string | null;
  submitted_by_name: string | null;
  /** What the reviewer asked for when they sent it back. */
  review_note: string | null;
  reviewed_at: string | null;
  reviewed_by_name: string | null;
  repeat_rule: "daily" | "weekdays" | "weekly" | "monthly" | null;
  repeat_interval: number | null;
  repeat_until: string | null;
  repeat_days: number[] | null;
  /** The first task in the series this one belongs to. */
  repeat_source_task_id: string | null;
  assignees: TaskboardMember[];
  attachments: TaskboardAttachment[];
  comments: TaskboardComment[];
}

export interface TaskboardList {
  id: string;
  board_id: string;
  title: string;
  position: number;
  created_by_kind: "admin" | "team" | null;
  created_by_id: string | null;
  /** Set when the list has been put away; its tasks are kept as they were. */
  archived_at?: string | null;
  archived_by?: string | null;
  tasks: TaskboardTask[];
  members: TaskboardMember[];
}

export interface TaskboardBoard {
  id: string;
  title: string;
  description: string | null;
  color: string;
  created_by_kind: "admin" | "team";
  created_by_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskboardActivity {
  id: string;
  board_id: string;
  task_id: string | null;
  actor_kind: "admin" | "team" | "system";
  actor_name: string | null;
  event_type: string;
  detail: string | null;
  created_at: string;
}

export interface TaskboardPayload {
  ok: true;
  portal: "admin" | "team";
  viewer: {
    kind: "admin" | "team";
    id: string;
    name: string;
    can_edit: boolean;
    can_manage: boolean;
    can_view_all_tasks: boolean;
    can_add_list: boolean;
  };
  boards: TaskboardBoard[];
  board: TaskboardBoard | null;
  lists: TaskboardList[];
  members: TaskboardMember[];
  available_members: TaskboardMember[];
  document_options: TaskboardDocumentOption[];
  activity: TaskboardActivity[];
}
