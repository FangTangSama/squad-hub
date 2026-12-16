import { useEffect, useState } from 'react'
import type { Session } from './session'
import { Avatar } from './art'

export function MemberAvatar({ session, id, online }: { session: Session; id: string; online?: boolean }) {
  const version = session.avatarVersions[id]
  const [image, setImage] = useState<{ id: string; version: string; url: string }>()
  useEffect(() => {
    if (!version) return
    let active = true
    void session.avatar(id, version).then(url => { if (active && url) setImage({ id, version, url }) })
    return () => { active = false }
  }, [session, id, version])
  const src = image && image.id === id && image.version === version ? image.url : undefined
  return <Avatar index={Math.max(0, session.profile.members.indexOf(id))} online={online} src={src} />
}
