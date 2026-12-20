import { useCallback, useLayoutEffect, useRef, useState } from "react"

export function followStep(distance: number, elapsed: number, viewport: number, reducedMotion: boolean): number {
  if (reducedMotion || distance <= 2 || distance >= viewport) return distance
  return Math.max(1, distance * (1 - Math.exp(-elapsed / 52)))
}

export function useTimelineScroll(threadId: string, loaded: boolean, lastUser: string | undefined, activeTurn: string | undefined, populated: boolean) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [detached, setDetached] = useState(false)
  const [readingTurn, setReadingTurn] = useState<string>()
  const [ready, setReady] = useState(!populated)
  const following = useRef(true)
  const previousTop = useRef(0)
  const pinning = useRef(false)
  const userInteracting = useRef(false)
  const interactTimer = useRef<number | undefined>(undefined)

  const clearInteraction = useCallback(() => {
    userInteracting.current = false
    if (interactTimer.current !== undefined) {
      window.clearTimeout(interactTimer.current)
      interactTimer.current = undefined
    }
  }, [])

  const markUserInteracting = useCallback(() => {
    userInteracting.current = true
    if (interactTimer.current !== undefined) window.clearTimeout(interactTimer.current)
    interactTimer.current = window.setTimeout(() => {
      userInteracting.current = false
      interactTimer.current = undefined
    }, 180)
  }, [])

  const pause = useCallback(() => {
    following.current = false
    clearInteraction()
    setDetached(true)
  }, [clearInteraction])

  useLayoutEffect(() => {
    if (!detached) setReadingTurn(undefined)
    else if (activeTurn !== undefined) setReadingTurn(activeTurn)
  }, [detached, activeTurn])

  const alignEnd = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const target = Math.max(0, el.scrollHeight - el.clientHeight)
    if (Math.abs(el.scrollTop - target) <= 0.5) {
      previousTop.current = el.scrollTop
      return
    }
    pinning.current = true
    el.scrollTop = target
    previousTop.current = el.scrollTop
    pinning.current = false
  }, [])

  const syncToBottom = useCallback(() => {
    if (!following.current || userInteracting.current) return
    alignEnd()
  }, [alignEnd])

  const jump = useCallback(() => {
    following.current = true
    clearInteraction()
    setDetached(false)
    setReadingTurn(undefined)
    alignEnd()
  }, [alignEnd, clearInteraction])

  useLayoutEffect(jump, [jump, threadId, loaded, lastUser, populated])

  // Returning to live output can replace many rows with one summary in this commit.
  useLayoutEffect(() => {
    if (!detached && readingTurn === undefined) alignEnd()
  }, [alignEnd, detached, readingTurn])

  // Hide the first unmeasured-estimate frame on thread open / load until virtualizer rows settle at the bottom.
  useLayoutEffect(() => {
    if (!populated) {
      setReady(true)
      return
    }
    setReady(false)
    if (following.current && !userInteracting.current) alignEnd()
    const frame = window.requestAnimationFrame(() => {
      if (following.current && !userInteracting.current) alignEnd()
      setReady(true)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [threadId, populated, alignEnd])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const scroll = () => {
      if (pinning.current) return
      const top = el.scrollTop
      const gap = el.scrollHeight - el.clientHeight - top
      const end = gap <= 2
      if (end && !following.current) {
        following.current = true
        clearInteraction()
        setDetached(false)
      } else if (!end && following.current && userInteracting.current && top < previousTop.current - 2) {
        pause()
      }
      previousTop.current = top
    }
    const wheel = (event: WheelEvent) => {
      if (event.deltaY < 0 && el.scrollTop > 0 && !event.ctrlKey) {
        markUserInteracting()
        pause()
      } else if (event.deltaY > 0) {
        clearInteraction()
      }
    }
    const pointerDown = () => {
      markUserInteracting()
    }
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === "PageUp" || event.key === "ArrowUp" || event.key === "Home") {
        markUserInteracting()
      }
    }
    // Pin directly when the viewport or canvas resizes while following, with no competing rAF chase loop.
    const observer = new ResizeObserver(syncToBottom)
    observer.observe(el)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    el.addEventListener("scroll", scroll, { passive: true })
    el.addEventListener("wheel", wheel, { passive: true })
    el.addEventListener("pointerdown", pointerDown, { passive: true })
    el.addEventListener("keydown", keyDown, { passive: true })
    return () => {
      observer.disconnect()
      clearInteraction()
      el.removeEventListener("scroll", scroll)
      el.removeEventListener("wheel", wheel)
      el.removeEventListener("pointerdown", pointerDown)
      el.removeEventListener("keydown", keyDown)
    }
  }, [clearInteraction, markUserInteracting, pause, populated, syncToBottom, threadId])

  return { scrollRef, detached, readingTurn, followingRef: following, ready, syncToBottom, pause, jump }
}
