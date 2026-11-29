/** B-994 (spec §4 手机): `/artifacts/:id` — one artifact full screen. */
import { useParams } from 'react-router-dom';
import { ArtifactViewer } from './ArtifactViewer';

export function ArtifactPage() {
    const { id } = useParams<{ id: string }>();
    return id ? <ArtifactViewer key={id} artifactId={id} mode="page" /> : null;
}
