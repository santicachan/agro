import { exportParties } from "@/lib/crm/parties-export";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return exportParties("customer", req);
}
