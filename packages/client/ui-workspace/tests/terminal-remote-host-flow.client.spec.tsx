// @vitest-environment jsdom
/** 终端页「新连接」把远端 SSH 向导接成主机连接流程。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { WorkspaceId, WorkspaceView } from 'coding-client-runtime/client'
import { makeTranslate } from 'coding-client-test-runtime'
import { zh as commonZh } from 'coding-client-locale/src/locales/zh.ts'
import type { WorkspacePickerProps } from '../src/client/contract/slots.ts'
import { zh } from '../src/client/locales.ts'
import { TerminalRemoteHostFlow } from '../src/client/TerminalRemoteHostFlow.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const t: WorkspacePickerProps['t'] = makeTranslate(zh, commonZh)

/** 装一份最小桌面桥：连接成功、目录列举返回一个子目录、选定后发布 marker。 */
function installDesktop() {
  const remoteSSH = {
    connect: vi.fn(async () => ({ kind: 'ready', mode: 'basic', connectionId: 'connection-1', homePath: '/home/coding' })),
    cancelConnect: vi.fn(async () => {}),
    listDirectories: vi.fn(async () => ({
      path: '/home/coding', entries: [{ name: 'project', path: '/home/coding/project', directory: true }],
    })),
    selectDirectory: vi.fn(async () => ({
      markerPath: '/local/markers/remote-workspace', remotePath: '/home/coding/project',
    })),
    close: vi.fn(async () => {}),
    rejectHostKey: vi.fn(async () => {}),
    profiles: vi.fn(async () => []),
    forgetProfile: vi.fn(async () => {}),
    reconnectWorkspace: vi.fn(async () => ({ kind: 'ready', mode: 'basic', connectionId: 'connection-2' })),
    subscribeProgress: vi.fn(() => () => {}),
  }
  vi.stubGlobal('codingDesktop', { remoteSSH })
  return remoteSSH
}

function workspace(): WorkspaceView {
  return {
    workspaceId: 'remote-workspace' as WorkspaceId,
    path: '/local/markers/remote-workspace',
    title: 'project',
    sessionIds: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function mount(open: boolean) {
  const onClose = vi.fn()
  const onConnected = vi.fn()
  const createWorkspace = vi.fn(async () => workspace())
  const view = render(<TerminalRemoteHostFlow open={open} onClose={onClose} onConnected={onConnected}
    createWorkspace={createWorkspace} t={t} />)
  return { onClose, onConnected, createWorkspace, unmount: view.unmount }
}

describe('TerminalRemoteHostFlow', () => {
  it('opens the remote home directory without asking for a folder', async () => {
    const desktop = installDesktop()
    const b = mount(true)

    fireEvent.change(screen.getByLabelText('主机'), { target: { value: 'dev.example.test' } })
    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'coding' } })
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'transient-only' } })
    fireEvent.click(screen.getByRole('button', { name: '连接' }))
    await waitFor(() => { expect(screen.getByRole('button', { name: '在主目录打开终端' })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: '在主目录打开终端' }))

    await waitFor(() => { expect(b.onConnected).toHaveBeenCalledWith('remote-workspace') })
    // 远端主目录直接发布 marker，不经过目录浏览步骤。
    expect(desktop.selectDirectory).toHaveBeenCalledWith('connection-1', '/home/coding')
    expect(b.createWorkspace).toHaveBeenCalledWith({ path: '/local/markers/remote-workspace', title: 'project' })
    expect(b.onClose).toHaveBeenCalledOnce()
  })

  it('still lets the operator pick another remote directory', async () => {
    installDesktop()
    const b = mount(true)

    fireEvent.change(screen.getByLabelText('主机'), { target: { value: 'dev.example.test' } })
    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'coding' } })
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'transient-only' } })
    fireEvent.click(screen.getByRole('button', { name: '连接' }))
    await waitFor(() => { expect(screen.getByRole('button', { name: '选择其他目录' })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: '选择其他目录' }))
    await waitFor(() => { expect(screen.getByRole('button', { name: '选择此文件夹' })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: '选择此文件夹' }))

    await waitFor(() => { expect(b.onConnected).toHaveBeenCalledWith('remote-workspace') })
    expect(b.createWorkspace).toHaveBeenCalledWith({ path: '/local/markers/remote-workspace', title: 'project' })
  })

  it('reports a cancelled connection without touching the workspace list', () => {
    installDesktop()
    const b = mount(true)

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(b.onClose).toHaveBeenCalledOnce()
    expect(b.onConnected).not.toHaveBeenCalled()
    expect(b.createWorkspace).not.toHaveBeenCalled()
  })

  it('renders nothing while the flow is closed', () => {
    installDesktop()
    mount(false)
    expect(screen.queryByLabelText('主机')).toBeNull()
  })
})
