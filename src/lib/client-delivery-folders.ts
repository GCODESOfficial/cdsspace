import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { lagosDate } from "@/lib/timebook";

/**
 * Delivery folders. Subscription work is filed by calendar month in Lagos
 * time, so a client's designs for October read as one "OCT 2026" thread;
 * one-off orders get a folder of their own. A delivery can be seen by the
 * client it was sent to, and by a teammate that client shared it, or its
 * folder, with.
 */

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** "2026-10-01" for any moment in October 2026, Lagos time. */
export function lagosMonthStart(at: Date | string = new Date()) {
  const day = typeof at === "string" ? at.slice(0, 10) : lagosDate(at);
  return `${day.slice(0, 7)}-01`;
}

/** "OCT 2026" for "2026-10-01". */
export function folderMonthTitle(periodMonth: string) {
  const [year, month] = periodMonth.slice(0, 7).split("-").map(Number);
  return `${MONTHS[(month || 1) - 1]} ${year}`;
}

export type DeliveryFolder = {
  id: string;
  client_user_id: string;
  kind: "subscription_month" | "order";
  subscription_id: string | null;
  design_request_id: string | null;
  period_month: string | null;
  title: string;
  status: string;
  created_at: string;
};

/** The client's folder for one calendar month, created the first time it is needed. */
export async function ensureMonthFolder(input: { clientUserId: string; subscriptionId: string | null; periodMonth: string; createdBy: string }) {
  const periodMonth = lagosMonthStart(input.periodMonth);
  await glashQuery(
    `insert into public.client_delivery_folders (client_user_id, kind, subscription_id, period_month, title, created_by)
     values ($1, 'subscription_month', $2, $3::date, $4, $5)
     on conflict (client_user_id, period_month) where kind = 'subscription_month' do nothing`,
    [input.clientUserId, input.subscriptionId, periodMonth, folderMonthTitle(periodMonth), input.createdBy],
  );
  return glashMaybeOne<DeliveryFolder>(
    `select * from public.client_delivery_folders where client_user_id = $1 and kind = 'subscription_month' and period_month = $2::date`,
    [input.clientUserId, periodMonth],
  );
}

/**
 * The folder an order's work is delivered into: its month for a subscription
 * order, or a folder of its own for a one-off order.
 */
export async function ensureOrderFolder(designRequestId: string, createdBy: string) {
  const order = await glashMaybeOne<{ id: string; user_id: string; title: string | null; display_id: string | null; subscription_id: string | null; quota_period_start: string | null; created_at: string }>(
    `select id, user_id, title, display_id, subscription_id, quota_period_start::text, created_at::text from public.design_requests where id = $1`,
    [designRequestId],
  );
  if (!order) throw new Error("That order no longer exists.");
  if (order.subscription_id) {
    return ensureMonthFolder({
      clientUserId: order.user_id,
      subscriptionId: order.subscription_id,
      periodMonth: order.quota_period_start || lagosMonthStart(new Date(order.created_at)),
      createdBy,
    });
  }
  await glashQuery(
    `insert into public.client_delivery_folders (client_user_id, kind, design_request_id, title, created_by)
     values ($1, 'order', $2, $3, $4)
     on conflict (design_request_id) where kind = 'order' and design_request_id is not null do nothing`,
    [order.user_id, order.id, [order.display_id, order.title].filter(Boolean).join(" ").slice(0, 160) || "Order", createdBy],
  );
  return glashMaybeOne<DeliveryFolder>(
    `select * from public.client_delivery_folders where design_request_id = $1 and kind = 'order'`,
    [order.id],
  );
}

/** Files a delivery into the folder its order belongs to. Returns the folder id. */
export async function fileDeliveryForOrder(deliveryId: string, designRequestId: string, createdBy: string) {
  const folder = await ensureOrderFolder(designRequestId, createdBy);
  if (!folder) return null;
  await glashQuery(`update public.client_deliveries set folder_id = $2, updated_at = now() where id = $1 and folder_id is null`, [deliveryId, folder.id]);
  return folder.id;
}

/**
 * Who a client is to a delivery: its owner, a teammate it (or its folder) was
 * shared with, or nobody. Only published work, or work awaiting the client's
 * account, is visible on the client side.
 */
export async function deliveryAccess(userId: string, deliveryId: string): Promise<"owner" | "teammate" | null> {
  const row = await glashMaybeOne<{ access: string }>(
    `select case
              when d.client_user_id = $1 then 'owner'
              when exists (
                select 1 from public.client_delivery_shares s
                  join public.client_team_members m on m.id = s.team_member_id and m.status = 'active' and m.member_user_id = $1
                 where s.delivery_id = d.id or (d.folder_id is not null and s.folder_id = d.folder_id)
              ) then 'teammate'
            end access
       from public.client_deliveries d
      where d.id = $2 and (d.status = 'awaiting_account' or (d.published_version > 0 and d.status not in ('archived', 'rejected')))
        and d.public_access_revoked_at is null`,
    [userId, deliveryId],
  );
  return (row?.access as "owner" | "teammate" | undefined) || null;
}

export type ClientFolderDelivery = {
  id: string;
  title: string;
  description: string | null;
  status: string;
  current_version: number;
  published_version: number;
  published_at: string | null;
  updated_at: string;
  public_token: string;
  folder_id: string | null;
  file_count: number;
  comment_count: number;
  last_client_review: string | null;
  owner_user_id: string;
  owner_name: string | null;
  shared: boolean;
};

/**
 * Everything a client can see, grouped into folders: their own folders, the
 * folders and single deliveries teammates shared with them, and anything of
 * theirs not filed in a folder yet.
 */
export async function foldersForClient(userId: string) {
  const deliveries = await glashQuery<ClientFolderDelivery>(
    `select d.id, d.title, d.description, d.status, d.current_version, d.published_version, d.published_at, d.updated_at, d.public_token::text,
            d.folder_id, d.client_user_id owner_user_id, coalesce(p.full_name, p.email) owner_name,
            (d.client_user_id <> $1) shared,
            (select count(*)::int from public.client_delivery_files f where f.delivery_id = d.id and f.version = greatest(d.published_version, 1)) file_count,
            (select count(*)::int from public.client_delivery_comments c where c.delivery_id = d.id) comment_count,
            (select c.kind from public.client_delivery_comments c where c.delivery_id = d.id and c.kind in ('approval','revision_request') order by c.created_at desc limit 1) last_client_review
       from public.client_deliveries d
       left join public.profiles p on p.id = d.client_user_id
      where (d.status = 'awaiting_account' or (d.published_version > 0 and d.status not in ('archived', 'rejected')))
        and d.public_access_revoked_at is null
        and (
          d.client_user_id = $1
          or exists (
            select 1 from public.client_delivery_shares s
              join public.client_team_members m on m.id = s.team_member_id and m.status = 'active' and m.member_user_id = $1
             where s.delivery_id = d.id or (d.folder_id is not null and s.folder_id = d.folder_id)
          )
        )
      order by coalesce(d.published_at, d.updated_at) desc
      limit 500`,
    [userId],
  );
  const folderIds = Array.from(new Set(deliveries.map((delivery) => delivery.folder_id).filter(Boolean))) as string[];
  const folders = folderIds.length
    ? await glashQuery<DeliveryFolder>(`select * from public.client_delivery_folders where id = any($1::uuid[])`, [folderIds])
    : [];
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const grouped = new Map<string, { folder: DeliveryFolder | null; deliveries: ClientFolderDelivery[] }>();
  for (const delivery of deliveries) {
    const key = delivery.folder_id || "unfiled";
    if (!grouped.has(key)) grouped.set(key, { folder: delivery.folder_id ? byId.get(delivery.folder_id) || null : null, deliveries: [] });
    grouped.get(key)!.deliveries.push(delivery);
  }
  // Newest month first; unfiled work last.
  return Array.from(grouped.values()).sort((a, b) => {
    if (!a.folder) return 1;
    if (!b.folder) return -1;
    return String(b.folder.period_month || b.folder.created_at).localeCompare(String(a.folder.period_month || a.folder.created_at));
  });
}

/** Opens the next version of a delivery and returns its number. */
export async function openNextVersion(deliveryId: string, note: string | null, createdBy: string) {
  const row = await glashMaybeOne<{ current_version: number }>(
    `update public.client_deliveries set current_version = current_version + 1, updated_at = now() where id = $1 returning current_version`,
    [deliveryId],
  );
  if (!row) throw new Error("Delivery not found.");
  await glashQuery(
    `insert into public.client_delivery_versions (delivery_id, version, note, created_by) values ($1, $2, $3, $4)
     on conflict (delivery_id, version) do nothing`,
    [deliveryId, row.current_version, note, createdBy],
  );
  return row.current_version;
}

/** The folder an order delivers into, if it exists yet, with how much is in it. Never creates one. */
export async function folderForOrder(designRequestId: string) {
  return glashMaybeOne<DeliveryFolder & { delivery_count: number; open_reviews: number }>(
    `select f.*,
            (select count(*)::int from public.client_deliveries d where d.folder_id = f.id) delivery_count,
            (select count(*)::int from public.client_deliveries d where d.folder_id = f.id and d.status = 'revision_requested') open_reviews
       from public.design_requests r
       join public.client_delivery_folders f
         on (r.subscription_id is not null and f.kind = 'subscription_month' and f.client_user_id = r.user_id
             and f.period_month = coalesce(r.quota_period_start, date_trunc('month', r.created_at at time zone 'Africa/Lagos')::date))
         or (r.subscription_id is null and f.kind = 'order' and f.design_request_id = r.id)
      where r.id = $1
      limit 1`,
    [designRequestId],
  );
}
