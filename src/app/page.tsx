import HomePage from "@/components/landing/HomePage";
import { getCatalogoPublico } from "@/lib/catalogo-publico";

// La portada lee el catálogo real. Se regenera sola cada 60 s y al instante
// cuando el admin guarda cambios (revalidatePath en /api/admin/products).
export const revalidate = 60;

export default async function Page() {
  const catalogo = await getCatalogoPublico();
  return <HomePage catalogo={catalogo} />;
}
