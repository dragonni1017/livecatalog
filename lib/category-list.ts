import { supabase } from '@/lib/supabase'
import { CACHE_TAGS, sharedCache } from '@/lib/shared-cache'
import type { Category } from '@/lib/types'

// The full category list (menu, filters, search terms), read on every home /
// search view. Shared across requests for an hour (lib/shared-cache.ts):
// categories only change by script (merges, renames), so a rename can take up
// to an hour to show. A failed read is never cached; it falls back to a plain
// read for that view.
const readCategories = sharedCache(async (): Promise<Category[]> => {
  const { data, error } = await supabase.from('categories').select('*').order('name')
  if (error) throw new Error(`categories: ${error.message}`)
  return (data ?? []) as Category[]
}, ['category-list-v1'], { tags: [CACHE_TAGS.categories], revalidate: 3600 })

export async function loadCategoryList(): Promise<Category[]> {
  try {
    return await readCategories()
  } catch {
    const { data } = await supabase.from('categories').select('*').order('name')
    return (data ?? []) as Category[]
  }
}
