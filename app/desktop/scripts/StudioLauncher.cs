using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Windows.Forms;

internal static class StudioLauncher
{
    private static void RequireEntry(string path, bool directory)
    {
        FileAttributes attributes = File.GetAttributes(path);
        if ((attributes & FileAttributes.ReparsePoint) != 0 ||
            (((attributes & FileAttributes.Directory) != 0) != directory))
            throw new IOException("更新目录不完整，或包含不支持的链接。");
    }

    private static string ReadBuildId(string pointer)
    {
        RequireEntry(pointer, false);
        // Delete sharing lets the publisher swap the pointer even during a launch.
        using (FileStream input = File.Open(pointer, FileMode.Open, FileAccess.Read,
            FileShare.Read | FileShare.Delete))
        {
            byte[] data = new byte[65];
            int length = 0;
            while (length < data.Length)
            {
                int count = input.Read(data, length, data.Length - length);
                if (count == 0) break;
                length += count;
            }
            if (length != data.Length || input.ReadByte() != -1 || data[64] != 10)
                throw new IOException("更新索引无效。");
            string id = System.Text.Encoding.ASCII.GetString(data, 0, 64);
            if (!Regex.IsMatch(id, "\\A[a-f0-9]{64}\\z", RegexOptions.CultureInvariant))
                throw new IOException("更新索引无效。");
            return id;
        }
    }

    [STAThread]
    private static int Main()
    {
        using (var progress = new LaunchProgress("正在检查本地版本…"))
        try
        {
            string root = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd(Path.DirectorySeparatorChar);
            for (DirectoryInfo directory = new DirectoryInfo(root); directory != null; directory = directory.Parent)
                RequireEntry(directory.FullName, true);
            string id = ReadBuildId(Path.Combine(root, "current"));
            string versions = Path.Combine(root, "versions");
            string version = Path.Combine(versions, id);
            string executable = Path.Combine(version, "Walangx Studio.exe");
            string resources = Path.Combine(version, "resources");
            string archive = Path.Combine(resources, "app.asar");
            RequireEntry(versions, true);
            RequireEntry(version, true);
            RequireEntry(executable, false);
            RequireEntry(resources, true);
            RequireEntry(archive, false);
            progress.Stage("正在校验工作台资源…");
            using (SHA256 sha = SHA256.Create())
            using (FileStream data = File.OpenRead(archive))
            {
                string digest = BitConverter.ToString(sha.ComputeHash(data)).Replace("-", "").ToLowerInvariant();
                if (!String.Equals(digest, id, StringComparison.Ordinal))
                    throw new IOException("当前构建校验失败。为避免打开旧版，请重新发布。");
            }
            var start = new ProcessStartInfo(executable) {
                UseShellExecute = false, WorkingDirectory = version, ErrorDialog = false };
            foreach (string inherited in new[] { "ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "NODE_PATH",
                "PORTABLE_EXECUTABLE_FILE", "PORTABLE_EXECUTABLE_DIR" })
                start.EnvironmentVariables.Remove(inherited);
            progress.Stage("正在启动工作台，等待窗口显示…");
            using (Process child = Process.Start(start))
            {
                if (child == null) throw new IOException("未能启动工作台。");
                progress.UntilVisible(child);
            }
            return 0;
        }
        catch (Exception error)
        {
            progress.Dispose();
            MessageBox.Show(error.Message + "\n\n请运行本机发布命令修复当前版本。", "浪浪创意工作台",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
