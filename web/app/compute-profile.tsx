'use client';
import {useEffect, useState} from 'react';
import {Button, Flex, Heading, Switch, Text, TextField} from '@radix-ui/themes';
import {request} from './workspace';

type Compute = {enabled: boolean; project_aws_credentials: boolean; host: string; folder: string};

export function ComputeProfile({projectId}: {projectId: string}) {
  const route = 'projects/' + encodeURIComponent(projectId) + '/compute';
  const [profile, setProfile] = useState<Compute>();
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    request<Compute>(route, undefined, undefined, controller.signal)
      .then(result => { if (!controller.signal.aborted) setProfile(result); })
      .catch(error => { if (!controller.signal.aborted) setMessage(error.message); });
    return () => controller.abort();
  }, [route]);
  async function save() {
    setSaving(true);
    try {
      setProfile(await request<Compute>(route, profile));
      setMessage('Verification settings saved for this project.');
    } catch (error) { setMessage((error as Error).message); }
    finally { setSaving(false); }
  }
  return <Flex direction="column" gap="2">
    <Heading size="2">Project verification runner</Heading>
    {profile && <><label><Switch checked={profile.enabled} disabled={saving} onCheckedChange={enabled => setProfile({...profile, enabled})}/> Run checks over SSH</label>
    {profile.enabled && <>
      <Text size="1">Choose a trusted SSH host with Python 3, Bubblewrap and the project toolchain. Tiller checks that its project files match yours before starting.</Text>
      <label>SSH host<TextField.Root value={profile.host} placeholder="user@runner" disabled={saving} onChange={e => setProfile({...profile, host:e.target.value})}/></label>
      <label>Project folder on runner<TextField.Root value={profile.folder} placeholder="/srv/project" disabled={saving} onChange={e => setProfile({...profile, folder:e.target.value})}/></label>
    </>}
    <label><Switch checked={profile.project_aws_credentials} disabled={saving} onCheckedChange={project_aws_credentials => setProfile({...profile, project_aws_credentials})}/> Use project credentials for S3 watches</label>
    <Text size="1">The desktop host passes AWS keys from .secrets/env directly to the S3 metadata reader. Chats see the object status and timestamp.</Text>
    <Button size="1" variant="soft" disabled={saving || (profile.enabled && (!profile.host || !profile.folder))} onClick={save}>Save settings</Button></>}
    {message && <Text role="status" size="2">{message}</Text>}
  </Flex>;
}
