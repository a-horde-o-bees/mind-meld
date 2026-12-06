/**
 * The label shown beside the app title: the package version, and the commit
 * the bundle was built from when the build could name one.
 */
export function versionLabel(version: string, commit: string | null | undefined): string {
  const short = commit?.trim().slice(0, 7)
  return short ? `${version}+${short}` : version
}
