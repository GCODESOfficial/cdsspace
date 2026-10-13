import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * The files a reviewer is being asked to approve.
 *
 * The approval queue shows these in place, so quality control is done by
 * looking at the work rather than by trusting a file count: a reviewer who has
 * to leave the page to see the files is a reviewer who approves without
 * seeing them.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireAdmin(req, "deliveries");
  if (denied) return denied;

  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Delivery is invalid." }, { status: 400 });

  const delivery = await glashMaybeOne<{
    id: string; title: string; description: string | null; status: string;
    current_version: number; external_url: string | null;
  }>(
    `select id, title, description, status, coalesce(current_version, 1) as current_version, external_url
       from public.client_deliveries where id = $1`,
    [id],
  );
  if (!delivery) return NextResponse.json({ error: "Delivery was not found." }, { status: 404 });

  const files = await glashQuery<{
    id: string; file_name: string; relative_path: string | null;
    file_size: string | null; file_kind: string; mime_type: string | null;
  }>(
    `select id, file_name, relative_path, file_size::text, file_kind, mime_type
       from public.client_delivery_files
      where delivery_id = $1 and version = $2
      order by position, created_at`,
    [id, delivery.current_version],
  ).catch(() => []);

  return NextResponse.json({
    ok: true,
    delivery: {
      id: delivery.id,
      title: delivery.title,
      description: delivery.description,
      status: delivery.status,
      version: delivery.current_version,
      externalUrl: delivery.external_url,
    },
    files: files.map((file) => ({
      id: file.id,
      name: file.file_name,
      path: file.relative_path || file.file_name,
      size: Number(file.file_size || 0),
      kind: file.file_kind,
      mimeType: file.mime_type,
      // Served through our own admin-checked endpoint; a storage URL would
      // outlive the session that was allowed to see it.
      url: `/api/admin/clients/deliveries/${delivery.id}/files/${file.id}`,
      previewUrl: file.file_kind === "image"
        ? `/api/admin/clients/deliveries/${delivery.id}/files/${file.id}?preview=1`
        : null,
    })),
  });
}
