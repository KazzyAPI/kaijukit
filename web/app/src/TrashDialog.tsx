import { Button, Dialog, useToast } from '@kaijukit/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { deletePage, deletePageTree, descendantCount, type Kind } from './api';

/** Confirm moving a page (with all its descendants) or a blog post to the trash. */
export function TrashDialog({ target, of = 'page', onClose, onTrashed }: { target: { id: string; title: string } | null; of?: Kind; onClose: () => void; onTrashed: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const blog = of === 'blogpost';
  const descendants = useQuery({ queryKey: ['descendants', target?.id], queryFn: () => descendantCount(target!.id), enabled: !!target && !blog, gcTime: 0, retry: false });
  const del = useMutation({
    mutationFn: (id: string) => (blog ? deletePage(id, false, of) : deletePageTree(id)),
    onSuccess: (_, id) => {
      for (const k of ['tree', 'blogs', 'recent']) void qc.invalidateQueries({ queryKey: [k] });
      qc.removeQueries({ queryKey: ['page', id] });
      toast({ title: `${blog ? 'Blog post' : 'Page'} moved to trash`, appearance: 'success' });
      onTrashed();
    },
    onError: (e) => toast({ title: `Couldn't delete the ${blog ? 'blog post' : 'page'}`, description: e.message, appearance: 'error' }),
  });
  const n = descendants.data?.count ?? 0;
  const more = descendants.data?.more ? '+' : '';
  const name = `"${target?.title || 'Untitled'}"`;
  return (
    <Dialog
      open={!!target}
      onClose={onClose}
      title={n > 0 ? `Move ${n + 1}${more} pages to trash?` : `Move ${blog ? 'blog post' : 'page'} to trash?`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button appearance="danger" loading={del.isPending} disabled={descendants.isPending && !blog} onClick={() => target && del.mutate(target.id)}>Move to trash</Button>
        </>
      }
    >
      <p style={{ margin: 0 }}>
        {descendants.isPending && !blog
          ? 'Counting child pages...'
          : n > 0
            ? `${name} and its ${n}${more} child ${n === 1 ? 'page' : 'pages'} go to the trash, ${n + 1}${more} in all.`
            : `${name} will be removed from the space.`}
      </p>
    </Dialog>
  );
}
