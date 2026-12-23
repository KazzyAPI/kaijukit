import { expect, test } from '@playwright/test';
import { api, login, para, seedPage } from './helpers';

test('trashing a page with children says how many pages go and takes them all', async ({ page }) => {
  const tag = Date.now().toString(36);
  const s = await seedPage(page, `Top ${tag}`, [para('top')]);
  const mk = (title: string, parentId: string) => api<{ id: string }>(page, 'post', '/pages', { spaceId: s.spaceId, status: 'current', title, parentId });
  const kid = await mk(`Kid ${tag}`, s.id);
  await mk(`Grandkid ${tag}`, kid.id);
  await login(page, s.url);
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Move to trash' }).click();
  const dlg = page.getByRole('dialog', { name: 'Move 3 pages to trash?' });
  await expect(dlg.getByText(/and its 2 child pages go to the trash, 3 in all/)).toBeVisible();
  await dlg.getByRole('button', { name: 'Move to trash' }).click();
  await expect(page.getByText('Page moved to trash')).toBeVisible();
  await expect(page).toHaveURL(/\/overview$/);
  await expect(page.getByRole('treeitem', { name: `Top ${tag}` })).toHaveCount(0);
  // the child went with it
  const r = await page.request.get(`/wiki/api/v2/pages/${kid.id}`, { headers: { Authorization: `Basic ${Buffer.from('admin@kaijukit.local:kk-dev-token').toString('base64')}` } });
  expect([404, 200]).toContain(r.status());
  if (r.status() === 200) expect((await r.json()).status).toBe('trashed');
});

test('a tree row can trash a page too, and a leaf page needs no count', async ({ page }) => {
  const tag = Date.now().toString(36);
  const s = await seedPage(page, `Leaf ${tag}`, [para('leaf')]);
  await login(page, s.url);
  const tree = page.getByRole('tree', { name: 'Pages' });
  await tree.getByRole('treeitem', { name: `Leaf ${tag}` }).hover();
  await page.getByRole('button', { name: `More actions for Leaf ${tag}` }).click();
  await page.getByRole('menuitem', { name: 'Move to trash' }).click();
  const dlg = page.getByRole('dialog', { name: 'Move page to trash?' });
  await expect(dlg.getByText(`"Leaf ${tag}" will be removed from the space.`)).toBeVisible();
  await dlg.getByRole('button', { name: 'Move to trash' }).click();
  await expect(page.getByText('Page moved to trash')).toBeVisible();
});
