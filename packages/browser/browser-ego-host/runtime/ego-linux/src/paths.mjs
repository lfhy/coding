import { homedir } from "node:os";
import { join } from "node:path";

const HOME = homedir();
const IS_WIN = process.platform === "win32";

/** Persistent browser profile — the Linux stand-in for the ego lite app's profile. */
export const DATA_DIR = IS_WIN
  ? join(process.env.LOCALAPPDATA || join(HOME, "AppData", "Local"), "ego-lite-linux")
  : join(process.env.XDG_DATA_HOME || join(HOME, ".local", "share"), "ego-lite-linux");

/** Runtime state shared across heredoc invocations (each run is its own process). */
export const STATE_DIR = IS_WIN
  ? process.env.EGO_LINUX_STATE_DIR || join(process.env.LOCALAPPDATA || join(HOME, "AppData", "Local"), "ego-lite-linux")
  : process.env.EGO_LINUX_STATE_DIR || join(process.env.XDG_STATE_HOME || join(HOME, ".local", "state"), "ego-lite-linux");

export const PROFILE_DIR = process.env.EGO_LINUX_PROFILE || join(DATA_DIR, "profile");
export const BROWSER_STATE_FILE = join(STATE_DIR, "browser.json");
export const SPACES_STATE_FILE = join(STATE_DIR, "spaces-server.json");
export const TASK_SPACE_FILE = join(STATE_DIR, "task-spaces.json");
/** Host 工作台的「隐藏页面指针」开关；每个渲染指针的进程都按它决定可见性。 */
export const CURSOR_STATE_FILE = join(STATE_DIR, "agent-cursor.json");

/** Where a stock Chrome keeps the profile we can import logins from. */
export const CHROME_CONFIG_CANDIDATES = IS_WIN
  ? [
      join(process.env.LOCALAPPDATA || join(HOME, "AppData", "Local"), "Google", "Chrome", "User Data"),
      join(process.env.ProgramFiles || "C:\\Program Files", "Google", "Chrome", "User Data"),
      join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Google", "Chrome", "User Data"),
      join(process.env.LOCALAPPDATA || join(HOME, "AppData", "Local"), "Microsoft", "Edge", "User Data"),
    ]
  : [
      join(HOME, ".config", "google-chrome"),
      join(HOME, ".config", "chromium"),
      join(HOME, ".config", "microsoft-edge"),
      join(HOME, ".config", "BraveSoftware", "Brave-Browser"),
    ];
