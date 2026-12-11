package com.attozero.regiamusiche;

import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import java.io.File;
import java.io.FileDescriptor;
import java.io.IOException;

/** Read-only filesystem operations behind the Android ATZ probe. */
final class AtzNativePathProbe {
    static final class Inspection {
        final String status;
        final String canonicalPath;

        Inspection(String status, String canonicalPath) {
            this.status = status;
            this.canonicalPath = canonicalPath;
        }
    }

    private AtzNativePathProbe() {}

    static Inspection inspectFile(String path) {
        return inspect(path, false);
    }

    static String canonicalDirectory(String path) throws IOException {
        Inspection result = inspect(path, true);
        if ("unreadable".equals(result.status)) throw new IOException("Unable to inspect directory");
        return result.canonicalPath;
    }

    private static Inspection inspect(String path, boolean directory) {
        if (!new File(path).isAbsolute()) return new Inspection("unsupported", null);
        try {
            // Check the original path before canonicalizing so errno can distinguish missing from inaccessible.
            int mode = Os.stat(path).st_mode;
            if (!(directory ? OsConstants.S_ISDIR(mode) : OsConstants.S_ISREG(mode))) {
                return new Inspection("unsupported", null);
            }
            return new Inspection("found", new File(path).getCanonicalPath());
        } catch (ErrnoException error) {
            return new Inspection(ioIssue(error), null);
        } catch (IOException | SecurityException error) {
            return new Inspection("unreadable", null);
        }
    }

    static String checkReadability(String path) {
        if (!new File(path).isAbsolute()) return "unreadable";
        try {
            if (!new File(path).getCanonicalPath().equals(path)) return "unreadable";
            FileDescriptor file = Os.open(path, OsConstants.O_RDONLY | OsConstants.O_NONBLOCK | OsConstants.O_NOFOLLOW, 0);
            try {
                return OsConstants.S_ISREG(Os.fstat(file).st_mode) ? "verified" : "unreadable";
            } finally {
                Os.close(file);
            }
        } catch (ErrnoException error) {
            return ioIssue(error);
        } catch (IOException | SecurityException error) {
            return "unreadable";
        }
    }

    private static String ioIssue(ErrnoException error) {
        return error.errno == OsConstants.ENOENT || error.errno == OsConstants.ENOTDIR ? "missing" : "unreadable";
    }
}
