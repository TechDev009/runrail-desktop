import { useCallback, useLayoutEffect, useRef, useState } from "react"

export function followStep(distance: number, elapsed: number, viewport: number, reducedMotion: boolean): number {
  if (reducedMotion || distance <= 2 || distance >= viewport) return distance
  return Math.max(1, distance * (1 - Math.exp(-elapsed / 52)))
}

export function useTimelineScroll(threadId: string, loaded: boolean, lastUser: string | undefined, activeTurn: string | undefined, populated: boolean) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [detached, setDetached] = useState(false)
  const [readingTurn, setReadingTurn] = useState<string>()
  const following = useRef(true)
  const previousTop = useRef(0)
  const pinning = useRef(false)
  const userScrolled = useRef(false)

  const pause = useCallback(() => {
    following.current = false
    userScrolled.current = false
    setDetached(true)
  }, [])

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

  const jump = useCallback(() => {
    following.current = true
    userScrolled.current = false
    setDetached(false)
    setReadingTurn(undefined)
    alignEnd()
  }, [alignEnd])

  useLayoutEffect(jump, [jump, threadId, loaded, lastUser, populated])
  // Returning to live output can replace many rows with one summary in this commit.
  useLayoutEffect(() => {
    if (!detached && readingTurn === undefined) alignEnd()
  }, [alignEnd, detached, readingTurn])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const syncToBottom = () => {
      if (!following.current || userScrolled.current) return
      alignEnd()
    }
    const scroll = () => {
      if (pinning.current) return
      const top = el.scrollTop
      const gap = el.scrollHeight - el.clientHeight - top
      const end = gap <= 2
      if (end && !following.current) {
        following.current = true
        userScrolled.current = false
        setDetached(false)
      } else if (!end && following.current && (userScrolled.current || top < previousTop.current - 4)) {
        pause()
      }
      previousTop.current = top
    }
    const wheel = (event: WheelEvent) => {
      if (event.deltaY < 0 && el.scrollTop > 0 && !event.ctrlKey) {
        userScrolled.current = true
        pause()
      } else if (event.deltaY > 0) {
        userScrolled.current = false
      }
    }
    // Pin directly when the canvas or viewport resizes while following, with no competing rAF chase loop.
    const observer = new ResizeObserver(syncToBottom)
    observer.observe(el)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    el.addEventListener("scroll", scroll, { passive: true })
    el.addEventListener("wheel", wheel, { passive: true })
    return () => {
      observer.disconnect()
      el.removeEventListener("scroll", scroll)
      el.removeEventListener("wheel", wheel)
    }
  }, [alignEnd, pause, populated, threadId])

  return { scrollRef, detached, readingTurn, pause, jump }
}
