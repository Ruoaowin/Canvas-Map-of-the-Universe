using System;
using System.Diagnostics;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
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
        private const int W=470, H=206;
        private readonly byte[] mask, pixels=new byte[W*H*4];
        private readonly long[] offsets=new long[90];
        private readonly int[] sizes=new int[90];
        private readonly BinaryReader frames;
        private readonly Dictionary<int,byte[]> rendered=new Dictionary<int,byte[]>();
        private int last=-1;
        [StructLayout(LayoutKind.Sequential, Pack=1)]
        private struct Blend { public byte Op, Flags, Alpha, Format; }
        [DllImport("user32.dll")] private static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr dest, ref Point pos, ref Size size, IntPtr src, ref Point origin, int key, ref Blend blend, int flags);
        [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc,IntPtr obj);
        [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr obj);
        [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
        protected override CreateParams CreateParams {
            get { var cp=base.CreateParams; cp.ExStyle |= 0x80000 | 0x08000000 | 0x80; return cp; }
        }
        protected override bool ShowWithoutActivation { get { return true; } }
        public PanelWindow() {
            frames=new BinaryReader(typeof(LaunchProgress).Assembly.GetManifestResourceStream("VelGlass.frames"));
            mask=frames.ReadBytes(W*H);
            for (int i=0;i<offsets.Length;i++) {
                sizes[i]=frames.ReadInt32(); offsets[i]=frames.BaseStream.Position;
                if(sizes[i]<=0 || sizes[i]>1048576 || sizes[i]+offsets[i]>frames.BaseStream.Length)throw new InvalidDataException();
                frames.BaseStream.Seek(sizes[i],SeekOrigin.Current);
            }
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            FormBorderStyle = FormBorderStyle.None;
            AutoScaleMode=AutoScaleMode.None;
            ClientSize = new Size(W,H);
            Rectangle area=Screen.FromPoint(Cursor.Position).WorkingArea;
            Location=new Point(area.Left+(area.Width-W)/2,area.Top+(area.Height-H)/2);
            Text = "浪浪创意工作台";
        }
        protected override void Dispose(bool disposing) {
            if(disposing && frames!=null)frames.Dispose();
            base.Dispose(disposing);
        }
        public void Render(int index,string status) {
            if(AccessibleDescription!=status)AccessibleDescription=status;
            if(index==last)return;
            byte[] frame;
            if(!rendered.TryGetValue(index,out frame)) {
                // Decode and mask each of the finite frames once. The old loop
                // repeated PNG decode, allocations and a 96k-pixel mask per tick.
                frames.BaseStream.Position=offsets[index];
                using(var stream=new MemoryStream(frames.ReadBytes(sizes[index])))
                using(var image=new Bitmap(stream))
                using(var prepared=new Bitmap(W,H,PixelFormat.Format32bppPArgb)) {
                    using(var g=Graphics.FromImage(prepared))g.DrawImageUnscaled(image,0,0);
                    var data=prepared.LockBits(new Rectangle(0,0,W,H),ImageLockMode.ReadWrite,PixelFormat.Format32bppPArgb);
                    try {
                        Marshal.Copy(data.Scan0,pixels,0,pixels.Length);
                        for(int i=0;i<mask.Length;i++) {
                            int a=mask[i],j=i*4;
                            if(a==255)continue;
                            for(int k=0;k<3;k++)pixels[j+k]=(byte)((pixels[j+k]*a+127)/255);
                            pixels[j+3]=(byte)a;
                        }
                    } finally {prepared.UnlockBits(data);}
                }
                frame=(byte[])pixels.Clone();rendered[index]=frame;
            }
            using(var surface=new Bitmap(W,H,PixelFormat.Format32bppPArgb)) {
                var data=surface.LockBits(new Rectangle(0,0,W,H),ImageLockMode.WriteOnly,PixelFormat.Format32bppPArgb);
                try {Marshal.Copy(frame,0,data.Scan0,frame.Length);} finally {surface.UnlockBits(data);}
                IntPtr dc=CreateCompatibleDC(IntPtr.Zero), bitmap=IntPtr.Zero, old=IntPtr.Zero;
                try {
                    bitmap=surface.GetHbitmap(Color.FromArgb(0));old=SelectObject(dc,bitmap);
                    Point pos=Location, origin=Point.Empty;Size size=new Size(W,H);
                    var blend=new Blend{Alpha=255,Format=1};
                    if(!UpdateLayeredWindow(Handle,IntPtr.Zero,ref pos,ref size,dc,ref origin,0,ref blend,2))throw new InvalidOperationException();
                    last=index;
                } finally {
                    if(old!=IntPtr.Zero)SelectObject(dc,old);
                    if(bitmap!=IntPtr.Zero)DeleteObject(bitmap);
                    DeleteDC(dc);
                }
            }
        }
    }

    private void Run()
    {
        try {
            using (var form = new PanelWindow())
            using (var timer = new System.Windows.Forms.Timer()) {
                bool motion = SystemInformation.UIEffectsEnabled;
                timer.Interval = motion ? 16 : 180;
                long nextCheck = 0;
                long firstFrame=-1;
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
                    if(ms<100)return;
                    if(firstFrame<0)firstFrame=ms;
                    try {
                        // Interpolated cadence: 90 pre-rendered frames at 25ms (~40fps).
                        form.Render(motion?(int)(((ms-firstFrame)/25)%90):0,stage);
                        if(!form.Visible)form.Show();
                    } catch { Application.ExitThread(); }
                };
                form.FormClosed += delegate { stopped = true; Application.ExitThread(); };
                timer.Start();
                if (!stopped) Application.Run();
            }
        } catch { } finally { stopped = true; }
    }
}
