'use client';

import ConfirmDialog from '@/components/ui/ConfirmDialog';
import type { Project } from '@/types';

interface Props {
    project: Project;
    onClose: () => void;
    onDeleted: (projectId: string) => void;
}

export default function DeleteProjectDialog({ project, onClose, onDeleted }: Props) {
    const remove = async () => {
        const res = await fetch(`/api/projects?id=${project.id}`, { method: 'DELETE' });
        // Already gone, for example deleted in another tab
        if (!res.ok && res.status !== 404) {
            const data = await res.json().catch(() => null);
            throw new Error(data?.error || 'The project could not be deleted. Please try again.');
        }
        onDeleted(project.id);
    };

    return (
        <ConfirmDialog title={`Delete “${project.name}”?`} confirmLabel="Delete project" onConfirm={remove} onClose={onClose}>
            This permanently deletes the project with all its sessions, conversations, memories and its knowledge graph. It can’t be undone.
        </ConfirmDialog>
    );
}
