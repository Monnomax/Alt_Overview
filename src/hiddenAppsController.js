// ALT_OVERVIEW_HIDDEN_APPS_CONTROLLER_V4
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Shell from "gi://Shell";

const HIDDEN_APPS_KEY = "app-grid-hidden-apps";

function fileExists(path) {
    return Gio.File.new_for_path(path).query_exists(null);
}

function ensureDirectory(path) {
    const directory = Gio.File.new_for_path(path);
    if (directory.query_exists(null)) return;

    try {
        directory.make_directory_with_parents(null);
    } catch (error) {
        if (!directory.query_exists(null)) throw error;
    }
}

function copyFile(sourcePath, targetPath) {
    ensureDirectory(GLib.path_get_dirname(targetPath));
    Gio.File.new_for_path(sourcePath).copy(
        Gio.File.new_for_path(targetPath),
        Gio.FileCopyFlags.OVERWRITE | Gio.FileCopyFlags.ALL_METADATA,
        null,
        null,
    );
}

function deleteFile(path) {
    const file = Gio.File.new_for_path(path);
    if (!file.query_exists(null)) return;

    try {
        file.delete(null);
    } catch (error) {
        if (file.query_exists(null)) throw error;
    }
}

function readText(path) {
    const [success, contents] = Gio.File.new_for_path(path).load_contents(null);
    if (!success) throw new Error(`Не вдалося прочитати ${path}`);
    return new TextDecoder("utf-8").decode(contents);
}

function writeText(path, contents) {
    ensureDirectory(GLib.path_get_dirname(path));
    GLib.file_set_contents(path, contents);
}

function setNoDisplay(contents) {
    const newline = contents.includes("\r\n") ? "\r\n" : "\n";
    const lines = contents.split(/\r?\n/);
    const sectionStart = lines.findIndex(
        (line) => line.trim() === "[Desktop Entry]",
    );

    if (sectionStart < 0)
        throw new Error("У .desktop-файлі немає секції [Desktop Entry].");

    let sectionEnd = lines.length;
    for (let index = sectionStart + 1; index < lines.length; index++) {
        if (/^\s*\[.*\]\s*$/.test(lines[index])) {
            sectionEnd = index;
            break;
        }
    }

    const noDisplayIndex = lines.findIndex(
        (line, index) =>
            index > sectionStart &&
            index < sectionEnd &&
            /^\s*NoDisplay\s*=/i.test(line),
    );

    if (noDisplayIndex >= 0)
        lines[noDisplayIndex] = "NoDisplay=true";
    else
        lines.splice(sectionEnd, 0, "NoDisplay=true");

    return lines.join(newline);
}

function removeNoDisplay(contents) {
    const newline = contents.includes("\r\n") ? "\r\n" : "\n";
    const lines = contents.split(/\r?\n/);
    const sectionStart = lines.findIndex(
        (line) => line.trim() === "[Desktop Entry]",
    );
    if (sectionStart < 0) return contents;

    let sectionEnd = lines.length;
    for (let index = sectionStart + 1; index < lines.length; index++) {
        if (/^\s*\[.*\]\s*$/.test(lines[index])) {
            sectionEnd = index;
            break;
        }
    }

    const noDisplayIndex = lines.findIndex(
        (line, index) =>
            index > sectionStart &&
            index < sectionEnd &&
            /^\s*NoDisplay\s*=/i.test(line),
    );
    if (noDisplayIndex >= 0) lines.splice(noDisplayIndex, 1);
    return lines.join(newline);
}

export class HiddenAppsController {
    constructor(settings, appDisplay) {
        this._settings = settings;
        this._appDisplay = appDisplay;
        this._appSystem = Shell.AppSystem.get_default();
        this._trackedApps = new Set();
        this._sourcePaths = new Map();
        this._refreshSourceId = 0;

        const dataDirectory = GLib.get_user_data_dir();
        this._applicationsDirectory = GLib.build_filenamev([
            dataDirectory,
            "applications",
        ]);
        this._stateDirectory = GLib.build_filenamev([
            dataDirectory,
            "alt-overview",
            "hidden-apps",
        ]);

        this._settingsChangedId = settings.connect(
            `changed::${HIDDEN_APPS_KEY}`,
            () => this._syncFromSettings(),
        );

        // Shell.AppSystem emits installed-changed after the desktop-file cache
        // has rescanned the user applications directory.
        this._installedChangedId = this._appSystem.connect(
            "installed-changed",
            () => {
                this._syncFromSettings();
                this._queueGridRefresh(250);
            },
        );

        this._syncFromSettings();
    }

    hideApp(appId, sourcePath = null) {
        if (!this._isValidAppId(appId)) return;
        if (sourcePath) this._sourcePaths.set(appId, sourcePath);

        const current = this._settings.get_strv(HIDDEN_APPS_KEY);
        if (!current.includes(appId))
            this._settings.set_strv(HIDDEN_APPS_KEY, [...current, appId]);
    }

    destroy() {
        if (this._settingsChangedId) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = 0;
        }

        if (this._installedChangedId && this._appSystem) {
            this._appSystem.disconnect(this._installedChangedId);
            this._installedChangedId = 0;
        }

        if (this._refreshSourceId) {
            GLib.source_remove(this._refreshSourceId);
            this._refreshSourceId = 0;
        }

        this._sourcePaths.clear();
    }

    _isValidAppId(appId) {
        return (
            typeof appId === "string" &&
            appId.length > 0 &&
            GLib.path_get_basename(appId) === appId &&
            appId.endsWith(".desktop")
        );
    }

    _pathsFor(appId) {
        return {
            target: GLib.build_filenamev([
                this._applicationsDirectory,
                appId,
            ]),
            metadata: GLib.build_filenamev([
                this._stateDirectory,
                `${appId}.json`,
            ]),
            backup: GLib.build_filenamev([
                this._stateDirectory,
                `${appId}.original`,
            ]),
        };
    }

    _resolveSourcePath(appId) {
        const preferredPath = this._sourcePaths.get(appId);
        if (preferredPath && fileExists(preferredPath)) return preferredPath;

        try {
            const appInfo = Gio.DesktopAppInfo.new(appId);
            const filename = appInfo?.get_filename?.();
            if (filename && fileExists(filename)) return filename;
        } catch (_error) {
            // A newly hidden desktop file may no longer be listed by AppInfo.
        }

        try {
            const app = this._appSystem.lookup_app(appId);
            const filename = app?.get_app_info?.()?.get_filename?.();
            if (filename && fileExists(filename)) return filename;
        } catch (_error) {
            // The source path passed by the context-menu action is preferred.
        }

        return null;
    }

    _readMetadata(path) {
        if (!fileExists(path)) return null;

        try {
            return JSON.parse(readText(path));
        } catch (error) {
            throw new Error(`Пошкоджені метадані резервної копії ${path}: ${error}`);
        }
    }

    _writeMetadata(path, metadata) {
        writeText(path, JSON.stringify(metadata, null, 2));
    }

    _ensureHidden(appId) {
        const paths = this._pathsFor(appId);
        let metadata = this._readMetadata(paths.metadata);

        if (!metadata) {
            if (fileExists(paths.target)) {
                // A user-level desktop file already exists: save it verbatim.
                ensureDirectory(this._stateDirectory);
                copyFile(paths.target, paths.backup);
                metadata = { version: 1, kind: "backup" };
                this._writeMetadata(paths.metadata, metadata);
            } else {
                const sourcePath = this._resolveSourcePath(appId);
                if (!sourcePath)
                    throw new Error(`Не знайдено вихідний .desktop-файл: ${appId}`);

                metadata = { version: 1, kind: "generated" };
                this._writeMetadata(paths.metadata, metadata);
                copyFile(sourcePath, paths.target);
            }
        } else if (metadata.version !== 1 ||
            !["backup", "generated"].includes(metadata.kind)) {
            throw new Error(`Невідомий формат резервної копії для ${appId}`);
        }

        if (!fileExists(paths.target)) {
            if (metadata.kind === "backup" && fileExists(paths.backup)) {
                copyFile(paths.backup, paths.target);
            } else {
                const sourcePath = this._resolveSourcePath(appId);
                if (!sourcePath)
                    throw new Error(`Не вдалося відновити копію .desktop: ${appId}`);
                copyFile(sourcePath, paths.target);
            }
        }

        const originalContents = readText(paths.target);
        const hiddenContents = setNoDisplay(originalContents);
        if (hiddenContents !== originalContents)
            writeText(paths.target, hiddenContents);
    }

    _restore(appId) {
        const paths = this._pathsFor(appId);
        const metadata = this._readMetadata(paths.metadata);
        if (!metadata) return;

        if (metadata.kind === "backup") {
            if (fileExists(paths.backup)) {
                // Restore the user's original file without changing its bytes.
                copyFile(paths.backup, paths.target);
                deleteFile(paths.backup);
            } else if (fileExists(paths.target)) {
                // Recovery fallback if the private backup was deleted manually.
                writeText(paths.target, removeNoDisplay(readText(paths.target)));
            }
        } else if (metadata.kind === "generated") {
            // No user file existed before hiding; remove the temporary override.
            deleteFile(paths.target);
        }

        deleteFile(paths.metadata);
    }

    _syncFromSettings() {
        const desiredApps = new Set(
            this._settings.get_strv(HIDDEN_APPS_KEY).filter((appId) =>
                this._isValidAppId(appId),
            ),
        );

        const trackedApps = new Set();

        for (const appId of this._trackedApps) {
            if (desiredApps.has(appId)) continue;
            try {
                this._restore(appId);
            } catch (error) {
                // Keep it tracked so a later settings change can retry restore.
                trackedApps.add(appId);
                logError(error, `[Alt Overview] Не вдалося відновити ${appId}`);
            }
        }

        for (const appId of desiredApps) {
            try {
                this._ensureHidden(appId);
                trackedApps.add(appId);
            } catch (error) {
                // Do not mark a failed hide as complete; the next desktop-cache
                // update or settings change will retry the operation.
                logError(error, `[Alt Overview] Не вдалося приховати ${appId}`);
            }
        }

        this._trackedApps = trackedApps;
        this._queueGridRefresh(900);
    }

    _queueGridRefresh(delay = 500) {
        if (this._refreshSourceId) {
            GLib.source_remove(this._refreshSourceId);
            this._refreshSourceId = 0;
        }

        this._refreshSourceId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            delay,
            () => {
                this._refreshSourceId = 0;
                this._appDisplay?._redisplay?.();
                return GLib.SOURCE_REMOVE;
            },
        );
    }
}
