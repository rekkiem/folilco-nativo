import { redirect } from "next/navigation";
import { getAdminSession } from "@/lib/auth";
import AdminProductosClient from "@/components/admin/AdminProductosClient";

export default async function AdminProductosPage() {
  const session = await getAdminSession();
  if (!session) redirect("/admin/login");
  return <AdminProductosClient />;
}
