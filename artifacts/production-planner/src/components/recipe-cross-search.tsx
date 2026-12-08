/**
 * "Also found in sub-recipes / recipes" — the other list's matches for the
 * search on this page, each a link straight to that item's editor
 * (rules: lib/recipe-cross-search.ts). Shown only while searching.
 */
import { Link } from "wouter";
import { ChevronRight } from "lucide-react";
import { useListRecipes, useListSubRecipes } from "@workspace/api-client-react";
import { crossSearchHref, crossSearchMatches, type CrossSearchItem } from "@/lib/recipe-cross-search";

export function RecipeCrossSearch({ show, query }: {
  /** Which list to search: the one this page is NOT showing. */
  show: "recipes" | "sub-recipes";
  query: string;
}) {
  const { data: recipes } = useListRecipes();
  const { data: subRecipes } = useListSubRecipes();
  const items = (show === "recipes" ? recipes : subRecipes) as CrossSearchItem[] | undefined;
  const matches = crossSearchMatches(items, query);
  if (matches.length === 0) return null;
  const title = show === "recipes" ? "Recipes" : "Sub-recipes";

  return (
    <section className="rounded-2xl border border-border bg-card overflow-hidden">
      <header className="px-4 py-3 border-b border-border bg-secondary/30">
        <h2 className="font-semibold">
          {title} <span className="text-muted-foreground font-normal">· {matches.length} matching “{query.trim()}”</span>
        </h2>
      </header>
      <ul className="divide-y divide-border">
        {matches.map(m => (
          <li key={m.id}>
            <Link
              href={crossSearchHref(show, m.id)}
              className="flex items-center gap-3 px-4 py-3 min-h-[48px] hover:bg-secondary/40 transition-colors"
            >
              <span className="flex-1 font-medium text-primary underline-offset-2 hover:underline">{m.name}</span>
              {m.note && (
                <span className="text-xs px-2 py-0.5 rounded-full bg-secondary text-muted-foreground">
                  {m.note === "draft" ? "Draft" : "Archived"}
                </span>
              )}
              <ChevronRight className="w-4 h-4 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
