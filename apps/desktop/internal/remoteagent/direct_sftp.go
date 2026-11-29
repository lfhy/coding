package remoteagent

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// directSFTPBackend 通过已验证的 SSH 连接执行有界文件操作，不启动远端 agent。
type directSFTPBackend struct {
	ssh            *ssh.Client
	sftp           *sftp.Client
	hasHardlink    bool
	hasPosixRename bool
	// shell 是 basic 连接的常驻控制面；为 nil 或不可用时全部操作走 SFTP。
	shell *directShell
}

func newDirectSFTPBackend(client *ssh.Client) (*directSFTPBackend, error) {
	if client == nil {
		return nil, errors.New("direct SFTP requires an SSH connection")
	}
	files, err := sftp.NewClient(client)
	if err != nil {
		return nil, fmt.Errorf("open remote SFTP subsystem: %w", err)
	}
	_, hardlink := files.HasExtension("hardlink@openssh.com")
	_, posixRename := files.HasExtension("posix-rename@openssh.com")
	return &directSFTPBackend{ssh: client, sftp: files, hasHardlink: hardlink, hasPosixRename: posixRename}, nil
}

// useShell 为 POSIX 远端启用常驻 shell 控制面。
// 文本读取优先走控制面的一次脚本；二进制读取、写入与编辑仍走 SFTP（写入需要原子
// 替换与版本守卫），远端没有 sh 时控制面会自行降级。
func (backend *directSFTPBackend) useShell() {
	if backend.shell == nil {
		backend.shell = newDirectShell(backend.ssh)
	}
}

// Close 释放 SFTP 子系统与控制面会话。
func (backend *directSFTPBackend) Close() error {
	var shellErr error
	if backend.shell != nil {
		shellErr = backend.shell.Close()
	}
	return errors.Join(shellErr, backend.sftp.Close())
}

// Home 只使用现有 SSH 探测命令获取远端用户目录，不在本机猜测路径。
func (backend *directSFTPBackend) Home(ctx context.Context) (string, error) {
	_, home, err := probeRemotePlatform(ctx, backend.ssh, defaultTimeout)
	if err != nil {
		return "", err
	}
	if !path.IsAbs(home) || strings.IndexByte(home, 0) >= 0 {
		return "", errors.New("remote home is not an absolute path")
	}
	return home, nil
}

// ResolvePath 只返回规范化路径与元数据；版本不由 resolve 承担，条件写入的版本来自
// stat 或 read（`sftp-sha256`），避免每次解析都读取整份文件内容。
func (backend *directSFTPBackend) ResolvePath(ctx context.Context, raw string) (ResolveResponse, error) {
	name, err := backend.resolve(ctx, "", raw, false)
	if err != nil {
		return ResolveResponse{}, err
	}
	info, err := backend.info(ctx, name, false)
	if errors.Is(err, os.ErrNotExist) {
		return ResolveResponse{Path: name}, nil
	}
	if err != nil {
		return ResolveResponse{}, err
	}
	return ResolveResponse{Path: name, Info: info}, nil
}

func (backend *directSFTPBackend) ListDirectories(ctx context.Context, raw string) (RemoteDirectory, error) {
	name, err := backend.resolve(ctx, "", raw, false)
	if err != nil {
		return RemoteDirectory{}, err
	}
	entries, err := backend.list(ctx, name, "")
	if err != nil {
		return RemoteDirectory{}, err
	}
	return RemoteDirectory{Path: name, Entries: entries}, nil
}

// Proxy 对受 bridge 绑定的 root 再执行路径约束；其他 agent 路由不可用。
func (backend *directSFTPBackend) Proxy(ctx context.Context, method, route string, body []byte) (ProxyResponse, error) {
	if method != http.MethodPost || (route != "/v1/resolve" && route != "/v1/stat" && route != "/v1/directories" && route != "/v1/read_file" && route != "/v1/read_bytes" && route != "/v1/update_file" && route != "/v1/edit_file" && route != "/v1/remove_file" && route != "/v1/move_file") {
		return ProxyResponse{}, errors.New("unsupported direct SFTP route")
	}
	if len(body) > maxRequestBytes {
		return ProxyResponse{}, errors.New("direct SFTP request exceeds byte limit")
	}
	request := ReadRequest{}
	var target any
	switch route {
	case "/v1/resolve":
		target = &ResolveRequest{}
	case "/v1/stat":
		target = &StatRequest{}
	case "/v1/directories":
		target = &ListRequest{}
	case "/v1/update_file":
		target = &WriteRequest{}
	case "/v1/edit_file":
		target = &EditRequest{}
	case "/v1/remove_file":
		target = &RemoveRequest{}
	case "/v1/move_file":
		target = &MoveRequest{}
	default:
		target = &request
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return directError(fail(http.StatusBadRequest, "invalid-json", err.Error())), nil
	}
	var trailing any
	if err := decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
		return directError(fail(http.StatusBadRequest, "invalid-json", "request must contain exactly one JSON value")), nil
	}
	noFollow := false
	noVersion := false
	switch value := target.(type) {
	case *ResolveRequest:
		request.Root, request.Path = value.Root, value.Path
	case *StatRequest:
		request.Root, request.Path, noFollow, noVersion = value.Root, value.Path, value.NoFollow, value.NoVersion
	case *ListRequest:
		request.Root, request.Path = value.Root, value.Path
	case *WriteRequest:
		request.Root, request.Path = value.Root, value.Path
	case *EditRequest:
		request.Root, request.Path = value.Root, value.Path
	case *RemoveRequest:
		request.Root, request.Path = value.Root, value.Path
	case *MoveRequest:
		// 目标目录由 backend.move 自己解析，这里只带来源路径做边界校验。
		request.Root, request.Path = value.Root, value.Path
	}
	if !path.IsAbs(request.Root) || strings.IndexByte(request.Root, 0) >= 0 {
		return directError(fail(http.StatusBadRequest, "invalid-path", "root must be an absolute path")), nil
	}
	name, err := backend.resolve(ctx, request.Root, request.Path, noFollow || route == "/v1/update_file" || route == "/v1/edit_file" || route == "/v1/remove_file")
	if err != nil {
		return directError(err), nil
	}
	var result any
	switch route {
	case "/v1/resolve", "/v1/stat":
		info, infoErr := backend.info(ctx, name, noFollow)
		if infoErr != nil && !errors.Is(infoErr, os.ErrNotExist) {
			return directError(infoErr), nil
		}
		// 只有 stat 的版本会参与条件写入；resolve 的身份只用到规范化后的路径，
		// 因此不为它读取文件内容计算 sftp-sha256（远端一次读取就是若干次往返）。
		if route == "/v1/stat" && !noVersion && info != nil && info.Type == "file" && info.Size != nil && *info.Size <= maxFileBytes {
			opened, statErr := backend.sftp.Stat(name)
			if statErr != nil {
				return directError(statErr), nil
			}
			info.Version, infoErr = backend.strongVersion(ctx, request.Root, name, opened)
			if infoErr != nil {
				return directError(infoErr), nil
			}
		}
		if route == "/v1/resolve" {
			result = ResolveResponse{Path: name, Info: info}
		} else {
			result = StatResponse{Info: info}
		}
	case "/v1/directories":
		canonicalRoot, rootErr := backend.canonical(ctx, path.Clean(request.Root))
		if rootErr != nil {
			return directError(rootErr), nil
		}
		entries, listErr := backend.list(ctx, name, canonicalRoot)
		if listErr != nil {
			return directError(listErr), nil
		}
		result = ListResponse{Path: name, Entries: entries}
	case "/v1/read_file", "/v1/read_bytes":
		limit := request.MaxBytes
		if limit <= 0 || limit > maxFileBytes {
			limit = maxFileBytes
		}
		read := backend.read
		if route == "/v1/read_file" {
			// 文本读取优先走控制面一次脚本；二进制内容（read_bytes）仍由 SFTP 分块读取。
			read = backend.readText
		}
		data, info, readErr := read(ctx, request.Root, name, limit)
		if readErr != nil {
			return directError(readErr), nil
		}
		v, versionErr := directSFTPStrongVersion(name, info, data)
		if versionErr != nil {
			return directError(versionErr), nil
		}
		if route == "/v1/read_file" {
			if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
				return directError(fail(http.StatusUnprocessableEntity, "not-text", "file is not valid UTF-8 text")), nil
			}
			result = ReadResponse{Path: name, Content: string(data), Version: v}
		} else {
			result = ReadBytesResponse{Path: name, ContentBase64: base64.StdEncoding.EncodeToString(data), Version: v}
		}
	case "/v1/update_file":
		result, err = backend.update(ctx, request.Root, name, *target.(*WriteRequest))
	case "/v1/edit_file":
		result, err = backend.edit(ctx, request.Root, name, *target.(*EditRequest))
	case "/v1/remove_file":
		result, err = backend.remove(ctx, name, *target.(*RemoveRequest))
	case "/v1/move_file":
		result, err = backend.move(ctx, name, *target.(*MoveRequest))
	}
	if err != nil {
		return directError(err), nil
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		return directError(err), nil
	}
	if len(encoded)+1 > maxResponseBytes {
		return directError(fail(http.StatusRequestEntityTooLarge, "response-too-large", "response exceeds the byte limit")), nil
	}
	return ProxyResponse{Status: http.StatusOK, ContentType: "application/json", Body: append(encoded, '\n')}, nil
}

func directError(err error) ProxyResponse {
	err = directRemoteError(err)
	status, code, message := http.StatusInternalServerError, "io-error", err.Error()
	var failure *agentFailure
	switch {
	case errors.As(err, &failure):
		status, code, message = failure.status, failure.code, failure.message
	case errors.Is(err, os.ErrNotExist):
		status, code = http.StatusNotFound, "not-found"
	case errors.Is(err, os.ErrPermission):
		status, code = http.StatusForbidden, "permission-denied"
	}
	var remoteStatus *sftp.StatusError
	if errors.As(err, &remoteStatus) {
		message = "remote SFTP operation failed"
	}
	data, _ := json.Marshal(struct {
		Error AgentError `json:"error"`
	}{Error: AgentError{Code: code, Message: message}})
	return ProxyResponse{Status: status, ContentType: "application/json", Body: append(data, '\n')}
}

func directRemoteError(err error) error {
	var status *sftp.StatusError
	if errors.As(err, &status) {
		switch status.FxCode() {
		case sftp.ErrSSHFxNoSuchFile:
			return os.ErrNotExist
		case sftp.ErrSSHFxPermissionDenied:
			return os.ErrPermission
		}
	}
	return err
}

func (backend *directSFTPBackend) check(ctx context.Context) error { return activeRequest(ctx) }

func (backend *directSFTPBackend) canonical(ctx context.Context, name string) (string, error) {
	if backend.shell != nil {
		// 控制面是加速层而不是权威：它报错时由 SFTP 给出最终结果。
		resolved, ok, err := backend.shell.canonical(ctx, name)
		if err == nil && ok {
			return resolved, nil
		}
	}
	missing := make([]string, 0, 4)
	for {
		if err := backend.check(ctx); err != nil {
			return "", err
		}
		_, err := backend.sftp.Lstat(name)
		err = directRemoteError(err)
		if err == nil {
			resolved, err := backend.sftp.RealPath(name)
			if err != nil {
				return "", directRemoteError(err)
			}
			if !path.IsAbs(resolved) {
				return "", fail(http.StatusForbidden, "outside-root", "SFTP returned a non-absolute path")
			}
			for i := len(missing) - 1; i >= 0; i-- {
				resolved = path.Join(resolved, missing[i])
			}
			return path.Clean(resolved), nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		parent := path.Dir(name)
		if parent == name {
			return "", err
		}
		missing = append(missing, path.Base(name))
		name = parent
	}
}

func (backend *directSFTPBackend) resolve(ctx context.Context, root, raw string, noFollow bool) (string, error) {
	if err := backend.check(ctx); err != nil {
		return "", err
	}
	value := strings.TrimSpace(raw)
	if value == "" || strings.IndexByte(value, 0) >= 0 {
		return "", fail(http.StatusBadRequest, "invalid-path", "path must be non-empty")
	}
	if strings.HasPrefix(value, "~") {
		home, err := backend.Home(ctx)
		if err != nil {
			return "", err
		}
		if value == "~" {
			value = home
		} else if strings.HasPrefix(value, "~/") {
			value = path.Join(home, value[2:])
		}
	}
	var canonicalRoot string
	if root != "" {
		var err error
		canonicalRoot, err = backend.canonical(ctx, path.Clean(root))
		if err != nil {
			return "", err
		}
		info, err := backend.sftp.Stat(canonicalRoot)
		if err != nil {
			return "", err
		}
		if !info.IsDir() {
			return "", fail(http.StatusBadRequest, "not-directory", "root is not a directory")
		}
	}
	if !path.IsAbs(value) {
		if root == "" {
			home, err := backend.Home(ctx)
			if err != nil {
				return "", err
			}
			value = path.Join(home, value)
		} else {
			value = path.Join(root, value)
		}
	}
	name := path.Clean(value)
	var err error
	if noFollow && name != path.Clean(root) {
		parent, parentErr := backend.canonical(ctx, path.Dir(name))
		if parentErr != nil {
			return "", parentErr
		}
		name = path.Join(parent, path.Base(name))
	} else {
		name, err = backend.canonical(ctx, name)
		if err != nil {
			return "", err
		}
	}
	return name, nil
}

func directWithin(root, candidate string) bool {
	return candidate == root || strings.HasPrefix(candidate, strings.TrimSuffix(root, "/")+"/")
}

func (backend *directSFTPBackend) info(ctx context.Context, name string, noFollow bool) (*PathInfo, error) {
	if err := backend.check(ctx); err != nil {
		return nil, err
	}
	// 控制面按符号链接本身描述路径；调用方传入的名字要么已规范化，要么正是
	// 需要 noFollow 语义的最后一个分量，因此与 SFTP 的 Stat/Lstat 分支等价。
	if backend.shell != nil {
		probe, ok, err := backend.shell.info(ctx, name)
		// 控制面把不可读目录也报成 missing；缺失语义交给 SFTP 给出权威结果。
		if err == nil && ok && probe.kind != "missing" {
			item := &PathInfo{Path: name, Type: probe.kind, Version: shellVersion(name, probe.kind, probe.meta)}
			if probe.kind == "file" {
				if size, sizeErr := shellMetaSize(probe.meta); sizeErr == nil {
					item.Size = &size
				}
			}
			return item, nil
		}
	}
	var info os.FileInfo
	var err error
	if noFollow {
		info, err = backend.sftp.Lstat(name)
	} else {
		info, err = backend.sftp.Stat(name)
	}
	if err != nil {
		return nil, directRemoteError(err)
	}
	item := &PathInfo{Path: name, Type: directType(info)}
	if info.Mode().IsRegular() {
		size := info.Size()
		item.Size = &size
	}
	item.Version, err = directSFTPMetadataVersion(name, info)
	return item, err
}

// SFTP v3 不提供 inode 或亚秒时间戳。元数据令牌只能展示，不能用于条件写入。
func directSFTPMetadataVersion(name string, info os.FileInfo) (string, error) {
	v, err := version(name, info)
	if err != nil {
		return "", err
	}
	return "sftp-meta:" + v, nil
}

// 可写文件的条件版本绑定完整内容，避免等长、同秒替换复用元数据令牌。
func directSFTPStrongVersion(name string, info os.FileInfo, content []byte) (string, error) {
	metadata, err := directSFTPMetadataVersion(name, info)
	if err != nil {
		return "", err
	}
	digest := sha256.New()
	_, _ = digest.Write([]byte(metadata))
	_, _ = digest.Write(content)
	return "sftp-sha256:" + hex.EncodeToString(digest.Sum(nil)), nil
}

func (backend *directSFTPBackend) strongVersion(ctx context.Context, root, name string, info os.FileInfo) (string, error) {
	if info.Size() > maxFileBytes {
		return "", fail(http.StatusConflict, "version-unavailable", "read_file cannot provide a version for a file above the writable byte limit")
	}
	// 用文本读取路径取内容：控制面可用时一条脚本就够，回退时仍是 SFTP 分块读。
	data, opened, err := backend.readText(ctx, root, name, maxFileBytes)
	if err != nil {
		return "", err
	}
	if opened.Size() != info.Size() || !opened.ModTime().Equal(info.ModTime()) || opened.Mode() != info.Mode() {
		return "", fail(http.StatusConflict, "stale-version", "file changed since it was read")
	}
	return directSFTPStrongVersion(name, opened, data)
}

func directSFTPRequireStrongVersion(value string) error {
	if !strings.HasPrefix(value, "sftp-sha256:") || len(value) != len("sftp-sha256:")+sha256.Size*2 {
		return fail(http.StatusConflict, "version-unavailable", "read_file or read_bytes to obtain a guarded SFTP version")
	}
	return nil
}

func directType(info os.FileInfo) string {
	if info.IsDir() {
		return "directory"
	}
	if info.Mode().IsRegular() {
		return "file"
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return "symlink"
	}
	return "other"
}

// shellList 用常驻控制面列举目录的一层子项。第二个返回值是 false 时调用方
// 必须回退 SFTP：控制面不可用（例如 Windows 远端或缺少 sh）。
// 条目的版本令牌由控制面元数据派生，只用于展示；写入守卫仍是 SFTP 强版本。
func (backend *directSFTPBackend) shellList(ctx context.Context, name string) ([]DirectoryEntry, bool, error) {
	if backend.shell == nil {
		return nil, false, nil
	}
	listed, ok, err := backend.shell.list(ctx, name)
	if err != nil || !ok {
		// 控制面失败时回退 SFTP，由权威路径产出一致结果或错误。
		return nil, false, nil
	}
	entries := make([]DirectoryEntry, 0, len(listed))
	responseBytes := len(name) + 64
	for _, entry := range listed {
		if err := backend.check(ctx); err != nil {
			return nil, false, err
		}
		if entry.name == "" || strings.ContainsAny(entry.name, "/\x00") || !utf8.ValidString(entry.name) {
			return nil, false, fail(http.StatusUnprocessableEntity, "invalid-path", "remote shell returned an invalid directory entry")
		}
		if len(entries) >= maxDirectoryItems {
			return nil, false, fail(http.StatusRequestEntityTooLarge, "too-many-entries", "directory exceeds the item limit")
		}
		child := path.Join(name, entry.name)
		if len(child) > maxRemotePathBytes {
			return nil, false, fail(http.StatusBadRequest, "invalid-path", "directory entry path exceeds the byte limit")
		}
		row := DirectoryEntry{
			Name: entry.name, Path: child, Type: entry.kind,
			Version: shellVersion(child, entry.kind, entry.meta),
		}
		if entry.kind == "file" {
			if size, sizeErr := shellMetaSize(entry.meta); sizeErr == nil {
				row.Size = &size
			}
		}
		encoded, err := json.Marshal(row)
		if err != nil {
			return nil, false, err
		}
		responseBytes += len(encoded) + 1
		if responseBytes > maxResponseBytes {
			return nil, false, fail(http.StatusRequestEntityTooLarge, "response-too-large", "directory response exceeds the byte limit")
		}
		entries = append(entries, row)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name < entries[j].Name })
	if err := ensureResponseFits(ListResponse{Path: name, Entries: entries}); err != nil {
		return nil, false, err
	}
	return entries, true, nil
}

// shellMetaSize 读取控制面元数据串的第一段大小字段；格式见 direct_shell.go。
func shellMetaSize(meta string) (int64, error) {
	size, _, _ := strings.Cut(meta, "|")
	if size == "" {
		return 0, errors.New("remote shell metadata has no size field")
	}
	return strconv.ParseInt(size, 10, 64)
}

func (backend *directSFTPBackend) list(ctx context.Context, name, root string) ([]DirectoryEntry, error) {
	if err := backend.check(ctx); err != nil {
		return nil, err
	}
	if entries, ok, err := backend.shellList(ctx, name); err != nil {
		return nil, err
	} else if ok {
		return entries, nil
	}
	info, err := backend.sftp.Stat(name)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, fail(http.StatusBadRequest, "not-directory", "path is not a directory")
	}
	stream, err := openDirectSearchDirectoryStream(ctx, backend.ssh)
	if err != nil {
		return nil, err
	}
	defer stream.Close()
	handle, err := stream.open(name)
	if err != nil {
		return nil, err
	}
	defer func() { _ = stream.closeHandle(handle) }()
	entries := make([]DirectoryEntry, 0, 128)
	responseBytes := len(name) + 64
	for {
		batch, done, err := stream.next(handle)
		if err != nil {
			return nil, err
		}
		for _, entry := range batch {
			if err := backend.check(ctx); err != nil {
				return nil, err
			}
			if entry.name == "." || entry.name == ".." {
				continue
			}
			if entry.name == "" || strings.ContainsAny(entry.name, "/\x00") || !utf8.ValidString(entry.name) {
				return nil, fail(http.StatusUnprocessableEntity, "invalid-path", "SFTP returned an invalid directory entry")
			}
			if len(entries) >= maxDirectoryItems {
				return nil, fail(http.StatusRequestEntityTooLarge, "too-many-entries", "directory exceeds the item limit")
			}
			// root 只是相对路径的基准，不再是访问边界；子项路径由 SFTP 服务器
			// 的账户权限决定是否可读。
			child := path.Join(name, entry.name)
			if len(child) > maxRemotePathBytes {
				return nil, fail(http.StatusBadRequest, "invalid-path", "directory entry path exceeds the byte limit")
			}
			// 符号链接不跟随；读取目标时另行解析并验证根范围。
			item, err := backend.sftp.Lstat(child)
			if err != nil {
				return nil, directRemoteError(err)
			}
			v, err := directSFTPMetadataVersion(child, item)
			if err != nil {
				return nil, err
			}
			row := DirectoryEntry{Name: entry.name, Path: child, Type: directType(item), Version: v}
			if item.Mode().IsRegular() {
				size := item.Size()
				row.Size = &size
			}
			encoded, err := json.Marshal(row)
			if err != nil {
				return nil, err
			}
			responseBytes += len(encoded) + 1
			if responseBytes > maxResponseBytes {
				return nil, fail(http.StatusRequestEntityTooLarge, "response-too-large", "directory response exceeds the byte limit")
			}
			entries = append(entries, row)
		}
		if done {
			break
		}
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name < entries[j].Name })
	if err := ensureResponseFits(ListResponse{Path: name, Entries: entries}); err != nil {
		return nil, err
	}
	return entries, nil
}

// readText 读取一个文本文件的完整内容。
//
// POSIX 控制面可用且文件在上限内时，用一条脚本完成符号链接拒绝、类型/可读性/大小
// 检查、读取前后的元数据比对与内容传输，一次往返即可；控制面不可用、远端没有 stat、
// 内容在上限外或读取期间变化时，回退逐操作的 SFTP 读取。
//
// 版本令牌仍由紧随其后的 SFTP stat 派生：写入守卫的 `sftp-sha256` 必须与 SFTP 读取
// 路径给出完全相同的值，控制面的秒级 mtime 不参与其中。
// @param root - 绑定的远端根，仅用于回退路径的包含性校验。
// @param name - 已规范化的远端绝对路径。
// @param limit - 本次允许读取的最大字节数。
// @returns 完整内容与远端元数据。
func (backend *directSFTPBackend) readText(ctx context.Context, root, name string, limit int64) ([]byte, os.FileInfo, error) {
	if backend.shell != nil && limit <= shellMaxReadBytes {
		found, ok, err := backend.shell.readText(ctx, name, limit)
		if err != nil {
			return nil, nil, err
		}
		if ok {
			if err := backend.check(ctx); err != nil {
				return nil, nil, err
			}
			info, statErr := backend.sftp.Stat(name)
			if statErr != nil {
				return nil, nil, statErr
			}
			// 脚本读到的字节数必须与最终 stat 一致；不一致说明读取期间文件变了。
			if !info.Mode().IsRegular() || info.Size() != found.size {
				return nil, nil, fail(http.StatusConflict, "file-changed", "file changed during read")
			}
			return found.content, info, nil
		}
	}
	return backend.read(ctx, root, name, limit)
}

func (backend *directSFTPBackend) read(ctx context.Context, root, name string, limit int64) ([]byte, os.FileInfo, error) {
	if err := backend.check(ctx); err != nil {
		return nil, nil, err
	}
	file, err := backend.sftp.Open(name)
	if err != nil {
		return nil, nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, nil, fail(http.StatusUnprocessableEntity, "not-regular-file", "target is not a regular file")
	}
	if info.Size() > limit {
		return nil, nil, fail(http.StatusRequestEntityTooLarge, "too-large", "file exceeds the requested byte limit")
	}
	// SFTP 没有 openat2 语义；读取前后都复核路径，若远端在检查期间换链则拒绝结果。
	if err := backend.recheck(ctx, root, name, info); err != nil {
		return nil, nil, err
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return nil, nil, err
	}
	if int64(len(data)) > limit {
		return nil, nil, fail(http.StatusRequestEntityTooLarge, "too-large", "file exceeds the requested byte limit")
	}
	after, err := file.Stat()
	if err != nil {
		return nil, nil, err
	}
	if !after.Mode().IsRegular() || after.Size() > limit {
		return nil, nil, fail(http.StatusRequestEntityTooLarge, "too-large", "file grew beyond the requested byte limit")
	}
	if int64(len(data)) != after.Size() {
		return nil, nil, fail(http.StatusConflict, "file-changed", "file changed during read")
	}
	if err := backend.recheck(ctx, root, name, after); err != nil {
		return nil, nil, err
	}
	return data, after, nil
}

func (backend *directSFTPBackend) recheck(ctx context.Context, root, name string, opened os.FileInfo) error {
	canonical, err := backend.canonical(ctx, name)
	if err != nil {
		return err
	}
	// 读取期间路径必须仍是同一个规范化目标；root 只用于解析，不构成边界。
	if canonical != name {
		return fail(http.StatusForbidden, "outside-root", "file path changed during read")
	}
	current, err := backend.sftp.Stat(name)
	if err != nil {
		return err
	}
	if !current.Mode().IsRegular() || current.Size() != opened.Size() || !current.ModTime().Equal(opened.ModTime()) {
		return fail(http.StatusConflict, "file-changed", "file changed during read")
	}
	return nil
}

// update 保留 agent 的观察结果与版本冲突语义；SFTP 不提供原子的版本 CAS。
func (backend *directSFTPBackend) update(ctx context.Context, root, name string, request WriteRequest) (WriteResponse, error) {
	if int64(len(request.Content)) > maxFileBytes {
		return WriteResponse{}, fail(http.StatusRequestEntityTooLarge, "too-large", "content exceeds the writable byte limit")
	}
	if !utf8.ValidString(request.Content) || strings.IndexByte(request.Content, 0) >= 0 {
		return WriteResponse{}, fail(http.StatusUnprocessableEntity, "not-text", "content must be valid UTF-8 text")
	}
	if len(name) > maxRemotePathBytes || len(root) > maxRemotePathBytes {
		return WriteResponse{}, fail(http.StatusBadRequest, "invalid-path", "path exceeds the byte limit")
	}
	info, err := backend.sftp.Lstat(name)
	err = directRemoteError(err)
	exists := err == nil
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return WriteResponse{}, err
	}
	if exists && !info.Mode().IsRegular() {
		return WriteResponse{}, fail(http.StatusUnprocessableEntity, "not-regular-file", "target is not a regular file")
	}
	createIfAbsent := false
	if request.Expected != nil {
		switch request.Expected.Kind {
		case "createIfAbsent":
			createIfAbsent = true
			if exists {
				return WriteResponse{}, fail(http.StatusConflict, "not-observed", "file already exists")
			}
		case "replaceIfVersion":
			if !exists {
				return WriteResponse{}, fail(http.StatusConflict, "stale-version", "file no longer exists")
			}
			if err := directSFTPRequireStrongVersion(request.Expected.Version); err != nil {
				return WriteResponse{}, err
			}
			currentVersion, err := backend.strongVersion(ctx, root, name, info)
			if err != nil {
				return WriteResponse{}, err
			}
			if currentVersion != request.Expected.Version {
				return WriteResponse{}, fail(http.StatusConflict, "stale-version", "file changed since it was read")
			}
		default:
			return WriteResponse{}, fail(http.StatusBadRequest, "invalid-write-expectation", "unsupported write expectation")
		}
	}
	if createIfAbsent && !backend.hasHardlink {
		return WriteResponse{}, fail(http.StatusNotImplemented, "sftp-hardlink-unsupported", "atomic create is not supported by this SFTP server")
	}
	if !createIfAbsent && !backend.hasPosixRename {
		return WriteResponse{}, fail(http.StatusNotImplemented, "sftp-posix-rename-unsupported", "atomic replacement is not supported by this SFTP server")
	}
	var before *string
	if exists && info.Size() <= maxFileBytes {
		old, opened, readErr := backend.read(ctx, root, name, maxFileBytes)
		if readErr == nil {
			if opened.Size() != info.Size() || !opened.ModTime().Equal(info.ModTime()) || opened.Mode() != info.Mode() {
				return WriteResponse{}, fail(http.StatusConflict, "stale-version", "file changed since it was read")
			}
			if utf8.Valid(old) && bytes.IndexByte(old, 0) < 0 {
				value := normalizeLineEndings(string(old))
				before = &value
			}
		} else {
			var failure *agentFailure
			if !errors.As(readErr, &failure) || failure.code != "too-large" {
				return WriteResponse{}, readErr
			}
		}
	}
	operation := "create"
	if exists {
		operation = "update"
	}
	after := normalizeLineEndings(request.Content)
	if err := ensureResponseFits(WriteResponse{Operation: operation, Version: "sftp-sha256:" + strings.Repeat("0", sha256.Size*2), Before: before, After: after}); err != nil {
		return WriteResponse{}, err
	}
	mode := os.FileMode(0o600)
	if exists {
		mode = info.Mode().Perm()
	}
	if err := backend.publish(ctx, root, name, []byte(request.Content), mode, request.Expected, createIfAbsent); err != nil {
		return WriteResponse{}, err
	}
	committed, err := backend.sftp.Stat(name)
	if err != nil {
		return WriteResponse{}, directCommitUnknown()
	}
	v, err := backend.strongVersion(ctx, root, name, committed)
	if err != nil {
		return WriteResponse{}, directCommitUnknown()
	}
	return WriteResponse{Operation: operation, Version: v, Before: before, After: after}, nil
}

func (backend *directSFTPBackend) edit(ctx context.Context, root, name string, request EditRequest) (EditResponse, error) {
	info, err := backend.sftp.Lstat(name)
	if err != nil {
		return EditResponse{}, directRemoteError(err)
	}
	if !info.Mode().IsRegular() {
		return EditResponse{}, fail(http.StatusUnprocessableEntity, "not-regular-file", "target is not a regular file")
	}
	// 写入路径仍用 SFTP 读取：原子替换与版本守卫都建立在 SFTP 的文件句柄语义上。
	data, opened, err := backend.read(ctx, root, name, maxFileBytes)
	if err != nil {
		return EditResponse{}, err
	}
	if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return EditResponse{}, fail(http.StatusUnprocessableEntity, "not-text", "file is not valid UTF-8 text")
	}
	if !utf8.ValidString(request.OldString) || !utf8.ValidString(request.NewString) || strings.IndexByte(request.OldString, 0) >= 0 || strings.IndexByte(request.NewString, 0) >= 0 {
		return EditResponse{}, fail(http.StatusUnprocessableEntity, "not-text", "edit must contain valid UTF-8 text")
	}
	v, err := directSFTPStrongVersion(name, opened, data)
	if err != nil {
		return EditResponse{}, err
	}
	if request.Expected != nil {
		if request.Expected.Kind != "replaceIfVersion" {
			return EditResponse{}, fail(http.StatusBadRequest, "invalid-write-expectation", "unsupported edit expectation")
		}
		if err := directSFTPRequireStrongVersion(request.Expected.Version); err != nil {
			return EditResponse{}, err
		}
		if request.Expected.Version != v {
			return EditResponse{}, fail(http.StatusConflict, "stale-version", "file changed since it was read")
		}
	}
	lineEndings := detectLineEndings(string(data))
	before := normalizeLineEndings(string(data))
	oldString := normalizeLineEndings(request.OldString)
	if oldString == "" {
		return EditResponse{}, fail(http.StatusBadRequest, "invalid-edit", "oldString must be non-empty")
	}
	newString := normalizeLineEndings(request.NewString)
	count := strings.Count(before, oldString)
	if count == 0 {
		return EditResponse{}, fail(http.StatusConflict, "edit-not-found", "oldString was not found")
	}
	if count > 1 && !request.ReplaceAll {
		return EditResponse{}, fail(http.StatusConflict, "ambiguous-edit", "oldString matched more than once")
	}
	after := strings.Replace(before, oldString, newString, 1)
	if request.ReplaceAll {
		after = strings.ReplaceAll(before, oldString, newString)
	}
	storedAfter := restoreLineEndings(after, lineEndings)
	if int64(len(storedAfter)) > maxFileBytes {
		return EditResponse{}, fail(http.StatusRequestEntityTooLarge, "too-large", "edited file exceeds the byte limit")
	}
	if err := ensureResponseFits(EditResponse{Version: "sftp-sha256:" + strings.Repeat("0", sha256.Size*2), Before: before, After: after}); err != nil {
		return EditResponse{}, err
	}
	write, err := backend.update(ctx, root, name, WriteRequest{Root: root, Path: name, Content: storedAfter, Expected: &WriteExpectation{Kind: "replaceIfVersion", Version: v}})
	if err != nil {
		return EditResponse{}, err
	}
	return EditResponse{Version: write.Version, Before: before, After: after}, nil
}

// remove 经 SFTP 删除一个条目。目录必须显式声明递归；递归遍历用 Lstat 判定子项
// 类型，因此符号链接作为条目本身删除，绝不跟随到它的目标。
func (backend *directSFTPBackend) remove(ctx context.Context, name string, request RemoveRequest) (RemoveResponse, error) {
	if err := backend.check(ctx); err != nil {
		return RemoveResponse{}, err
	}
	info, err := backend.sftp.Lstat(name)
	if err != nil {
		return RemoveResponse{}, directRemoteError(err)
	}
	kind := "other"
	switch {
	case info.IsDir():
		kind = "directory"
	case info.Mode().IsRegular():
		kind = "file"
	}
	if kind == "directory" {
		if !request.Recursive {
			return RemoveResponse{}, fail(http.StatusConflict, "is-directory", "target is a directory; pass recursive to delete it and everything inside")
		}
		if err := backend.removeTree(ctx, name); err != nil {
			return RemoveResponse{}, err
		}
		return RemoveResponse{Type: kind}, nil
	}
	if err := backend.check(ctx); err != nil {
		return RemoveResponse{}, err
	}
	if err := backend.sftp.Remove(name); err != nil {
		return RemoveResponse{}, directRemoteError(err)
	}
	return RemoveResponse{Type: kind}, nil
}

// move 经 SFTP 重命名一个条目。目标已存在时先拒绝：SFTP 的 Rename 会直接覆盖
// 远端同名文件，因此这里的预检查是唯一的防覆盖环节。
func (backend *directSFTPBackend) move(ctx context.Context, name string, request MoveRequest) (MoveResponse, error) {
	if err := backend.check(ctx); err != nil {
		return MoveResponse{}, err
	}
	directory, err := backend.resolve(ctx, request.Root, request.Directory, false)
	if err != nil {
		return MoveResponse{}, err
	}
	info, err := backend.sftp.Lstat(name)
	if err != nil {
		return MoveResponse{}, directRemoteError(err)
	}
	kind := "other"
	switch {
	case info.IsDir():
		kind = "directory"
	case info.Mode().IsRegular():
		kind = "file"
	}
	target := request.Name
	if target == "" {
		target = path.Base(name)
	}
	if target == "" || target == "." || target == ".." || strings.ContainsAny(target, "/\\") {
		return MoveResponse{}, fail(http.StatusBadRequest, "invalid-name", "target name must be a single path segment")
	}
	destination := path.Join(directory, target)
	if kind == "directory" && (destination == name || strings.HasPrefix(destination, name+"/")) {
		return MoveResponse{}, fail(http.StatusBadRequest, "move-into-itself", "target directory is inside the source directory")
	}
	if _, statErr := backend.sftp.Lstat(destination); statErr == nil {
		return MoveResponse{}, fail(http.StatusConflict, "already-exists", "destination already exists")
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return MoveResponse{}, directRemoteError(statErr)
	}
	if err := backend.check(ctx); err != nil {
		return MoveResponse{}, err
	}
	if err := backend.sftp.Rename(name, destination); err != nil {
		return MoveResponse{}, directRemoteError(err)
	}
	return MoveResponse{Path: destination, Type: kind}, nil
}

// removeTree 深度优先删除一棵远端目录树，先删子项再删目录本身。
func (backend *directSFTPBackend) removeTree(ctx context.Context, name string) error {
	if err := backend.check(ctx); err != nil {
		return err
	}
	entries, err := backend.sftp.ReadDir(name)
	if err != nil {
		return directRemoteError(err)
	}
	for _, entry := range entries {
		if err := backend.check(ctx); err != nil {
			return err
		}
		child := path.Join(name, entry.Name())
		if entry.IsDir() {
			if err := backend.removeTree(ctx, child); err != nil {
				return err
			}
			continue
		}
		if err := backend.sftp.Remove(child); err != nil {
			return directRemoteError(err)
		}
	}
	if err := backend.check(ctx); err != nil {
		return err
	}
	if err := backend.sftp.RemoveDirectory(name); err != nil {
		return directRemoteError(err)
	}
	return nil
}

func directCommitUnknown() error {
	return fail(http.StatusServiceUnavailable, "commit-unknown", "remote file may have changed; read its current version before retrying")
}

// publish 的提交请求同步执行；其结果不明时不推断提交失败。
func (backend *directSFTPBackend) publish(ctx context.Context, root, name string, content []byte, mode os.FileMode, expected *WriteExpectation, createIfAbsent bool) (result error) {
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return err
	}
	temporary := path.Join(path.Dir(name), ".coding-agent-write-"+hex.EncodeToString(random[:]))
	if err := backend.check(ctx); err != nil {
		return err
	}
	file, err := backend.sftp.OpenFile(temporary, os.O_CREATE|os.O_EXCL|os.O_WRONLY)
	if err != nil {
		return directRemoteError(err)
	}
	defer func() {
		if cleanupErr := backend.sftp.Remove(temporary); cleanupErr != nil && !errors.Is(directRemoteError(cleanupErr), os.ErrNotExist) && result == nil {
			result = directCommitUnknown()
		}
	}()
	if err := file.Chmod(mode); err != nil {
		_ = file.Close()
		return directRemoteError(err)
	}
	written, writeErr := file.Write(content)
	closeErr := file.Close()
	if writeErr != nil {
		return directRemoteError(writeErr)
	}
	if written != len(content) {
		return io.ErrShortWrite
	}
	if closeErr != nil {
		return directRemoteError(closeErr)
	}
	if err := backend.check(ctx); err != nil {
		return err
	}
	// 临时文件及目标父目录必须仍在同一已验证根内；提交后不重试。
	resolved, err := backend.resolve(ctx, root, name, true)
	if err != nil {
		return err
	}
	if resolved != name {
		return fail(http.StatusConflict, "stale-version", "file path changed since it was read")
	}
	canonicalTemp, err := backend.canonical(ctx, temporary)
	if err != nil {
		return err
	}
	if canonicalTemp != temporary {
		return fail(http.StatusForbidden, "outside-root", "temporary file path changed")
	}
	current, err := backend.sftp.Lstat(name)
	err = directRemoteError(err)
	if createIfAbsent {
		if err == nil {
			return fail(http.StatusConflict, "not-observed", "file already exists")
		}
		if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	} else {
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if err == nil && !current.Mode().IsRegular() {
			return fail(http.StatusUnprocessableEntity, "not-regular-file", "target is not a regular file")
		}
		if expected != nil && expected.Kind == "replaceIfVersion" {
			if errors.Is(err, os.ErrNotExist) {
				return fail(http.StatusConflict, "stale-version", "file no longer exists")
			}
			if err := directSFTPRequireStrongVersion(expected.Version); err != nil {
				return err
			}
			v, versionErr := backend.strongVersion(ctx, root, name, current)
			if versionErr != nil {
				return versionErr
			}
			if v != expected.Version {
				return fail(http.StatusConflict, "stale-version", "file changed since it was read")
			}
		}
	}
	if err := backend.check(ctx); err != nil {
		return err
	}
	if createIfAbsent {
		err = backend.sftp.Link(temporary, name)
	} else {
		err = backend.sftp.PosixRename(temporary, name)
	}
	if err != nil {
		return directCommitUnknown()
	}
	return nil
}
