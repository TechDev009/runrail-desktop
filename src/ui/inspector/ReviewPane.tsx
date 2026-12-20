import { useEffect } from "react"
import { showFolder, useShownFolder } from "../../app/folderGit"
import { useReviewScopeRequest } from "../../app/panels"
import { ReviewChanges } from "./review/ReviewChanges"

export { commentPrompt } from "./review/shared"
export { PushDialog, prBase, PrDialog } from "./review/Dialogs"

export function ReviewPane({ threadId }: { readonly threadId: string }) {
  const folder = useShownFolder(threadId)
  const request = useReviewScopeRequest((state) => state.request?.threadId === threadId ? state.request : undefined)
  useEffect(() => {
    if (folder !== undefined && request !== undefined) showFolder(threadId, undefined)
  }, [folder, request?.requestId, threadId])
  return <ReviewChanges key={folder ?? ""} threadId={threadId} {...(folder === undefined ? {} : { folder })} />
}

/** The changes in the thread's checkout or a related folder; pushes, pull requests and the second-pass review are the checkout's only. */

