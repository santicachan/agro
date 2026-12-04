import Link from "next/link";
import { rootCategories } from "@/lib/marketplace/categories";
import { cn } from "@/lib/utils";

/** Visible Marketplace filters: all root categories, including Campos and Estancias. */
export function MarketplaceCategoryNav({ current }: { current?: string }) {
  const roots = rootCategories();
  return (
    <nav className="mb-6 flex gap-2 overflow-x-auto pb-1" aria-label="Categorías del marketplace">
      <Link
        href="/marketplace"
        className={cn("h-10 shrink-0 rounded-full border px-4 leading-10 text-sm font-medium", !current ? "bg-primary text-primary-foreground" : "bg-card")}
      >
        Todo el marketplace
      </Link>
      {roots.map((c) => (
        <Link
          key={c.slug}
          href={`/marketplace/${c.slug}`}
          className={cn("h-10 shrink-0 rounded-full border px-4 leading-10 text-sm font-medium", c.slug === current ? "bg-primary text-primary-foreground" : "bg-card")}
        >
          {c.name}
        </Link>
      ))}
    </nav>
  );
}
