using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Threading;
using System.Windows.Forms;

// The old renderer may already be gone and the new one not yet running.
// Keep painting independently of hashing, NSIS and Electron's event loop.
internal sealed class LaunchProgress : IDisposable
{
    private readonly Stopwatch clock = Stopwatch.StartNew();
    private readonly Thread thread;
    private volatile string stage;
    private volatile bool stopped;
    private volatile Process child;

    public LaunchProgress(string initial)
    {
        stage = initial;
        thread = new Thread(Run) { IsBackground = true };
        try { thread.SetApartmentState(ApartmentState.STA); thread.Start(); }
        catch { stopped = true; } // Presentation must never prevent a launch.
    }

    public void Stage(string value) { stage = value; }
    public void UntilVisible(Process process)
    {
        child = process;
        // Only the helper waits, never the workbench. Bound the lifetime if
        // startup hangs or an older build never presents a main window.
        try { if (!stopped) thread.Join(45000); } catch { }
    }
    public void Dispose()
    {
        stopped = true;
        try { if (thread.IsAlive) thread.Join(180); } catch { }
    }

    private sealed class PanelWindow : Form
    {
        protected override bool ShowWithoutActivation { get { return true; } }
        public PanelWindow() {
            DoubleBuffered = true;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.None;
            BackColor = Color.FromArgb(27, 18, 34);
            ClientSize = new Size(410, 126);
            Text = "浪浪创意工作台";
        }
    }

    private void Run()
    {
        try {
            using (var form = new PanelWindow())
            using (var timer = new System.Windows.Forms.Timer())
            using (var title = new Font("Microsoft YaHei UI", 11, FontStyle.Bold))
            using (var label = new Font("Microsoft YaHei UI", 9))
            using (var muted = new SolidBrush(Color.FromArgb(215, 199, 222)))
            using (var accent = new SolidBrush(Color.FromArgb(255, 183, 195)))
            using (var track = new SolidBrush(Color.FromArgb(71, 52, 79))) {
                bool motion = SystemInformation.UIEffectsEnabled;
                timer.Interval = motion ? 40 : 180;
                long nextCheck = 0;
                form.Paint += delegate(object sender, PaintEventArgs e) {
                    Graphics g = e.Graphics;
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    double t = clock.Elapsed.TotalSeconds;
                    g.FillEllipse(accent, 24, 30, 8, 8);
                    g.DrawString("浪浪创意工作台", title, Brushes.White, 42, 21);
                    string elapsed = ((int)t).ToString() + " 秒";
                    g.DrawString(elapsed, label, muted, 385-g.MeasureString(elapsed,label).Width, 24);
                    g.DrawString(stage, label, muted, 22, 57);
                    g.FillRectangle(track,24,96,362,4);
                    float x = motion ? (float)(24+143*(1-Math.Cos(t*3.2))) : 167;
                    using (var light = new LinearGradientBrush(new RectangleF(x,96,76,4),track.Color,accent.Color,0f)) {
                        light.SetBlendTriangularShape(.5f);
                        g.FillRectangle(light,x,96,76,4);
                    }
                };
                timer.Tick += delegate {
                    if (stopped) { Application.ExitThread(); return; }
                    long ms = clock.ElapsedMilliseconds;
                    Process app = child;
                    if (app != null && ms >= nextCheck) {
                        nextCheck = ms + 100;
                        try {
                            app.Refresh();
                            if (app.HasExited || app.MainWindowHandle != IntPtr.Zero) { Application.ExitThread(); return; }
                        } catch { Application.ExitThread(); return; }
                    }
                    if (!form.Visible && ms >= 250) form.Show();
                    if (form.Visible) form.Invalidate();
                };
                form.FormClosed += delegate { stopped = true; Application.ExitThread(); };
                timer.Start();
                if (!stopped) Application.Run();
            }
        } catch { } finally { stopped = true; }
    }
}
