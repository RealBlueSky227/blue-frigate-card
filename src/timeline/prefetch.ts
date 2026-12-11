/** Request only an uncovered edge, with overlap to reconcile recording seams. */
export function timelinePrefetchRange(after:number,before:number,coverage?:{after:number;before:number}):{after:number;before:number}|undefined {
  if(!coverage || coverage.before<=after || coverage.after>=before)return {after,before};
  if(coverage.after<=after && coverage.before>=before)return undefined;
  // If both edges are missing, fill the larger side first. The next warm pass
  // can fetch the other side without ever representing unrequested data as known.
  if(coverage.after-after>=before-coverage.before)return {after,before:Math.min(before,coverage.after+10)};
  return {after:Math.max(after,coverage.before-10),before};
}
