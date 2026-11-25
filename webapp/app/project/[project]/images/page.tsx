import { ImageQueue } from "./ImageQueue";
export const dynamic = "force-dynamic";
export default async function Page(props: { params: Promise<{ project: string }> }) {
  const params = await props.params;
  const project = decodeURIComponent(params.project);
  return (
    <ImageQueue project={project} projectName={project} />
  );
}
