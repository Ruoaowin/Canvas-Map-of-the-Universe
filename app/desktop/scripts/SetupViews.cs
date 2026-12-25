using System;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

internal static partial class SetupCheck {
    static readonly Color Ink=Color.FromArgb(242,245,252), Muted=Color.FromArgb(183,196,216), Night=Color.FromArgb(21,26,36), Field=Color.FromArgb(36,45,61), Blue=Color.FromArgb(36,90,214);
    static string BuildVersion="";
    static Font TypeFace(float size,bool bold=false) {return new Font("Microsoft YaHei UI",size,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel);}
    static Label Copy(string text,int x,int y,int width,int height,int size=14,bool bold=false) {
        return new Label{Text=text,Left=x,Top=y,Width=width,Height=height,Font=TypeFace(size,bold),ForeColor=bold?Ink:Muted,BackColor=Color.Transparent,UseMnemonic=false};
    }
    sealed class Header:Panel {
        readonly Image logo;
        public Header(){DoubleBuffered=true;using(var stream=typeof(SetupCheck).Assembly.GetManifestResourceStream("brand.png"))if(stream!=null)logo=new Bitmap(Image.FromStream(stream));}
        protected override void Dispose(bool disposing){if(disposing && logo!=null)logo.Dispose();base.Dispose(disposing);}
        protected override void OnPaintBackground(PaintEventArgs e){
            var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;g.ScaleTransform(Width/660f,Height/94f);
            using(var gradient=new LinearGradientBrush(new Rectangle(0,0,660,94),Color.FromArgb(29,39,58),Color.FromArgb(27,49,96),0f))g.FillRectangle(gradient,0,0,660,94);
            for(int i=0;i<14;i++)using(var pen=new Pen(Color.FromArgb(80+i*6,85,146,255),1.25f))g.DrawBezier(pen,315,110+i*4,460,128-i*9,515,-64+i*10,690,22+i*6);
            if(logo!=null)g.DrawImage(logo,28,23,48,48);
            g.ResetTransform();
        }
    }
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool ReleaseCapture();
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr window,int msg,IntPtr w,IntPtr l);
    static GraphicsPath Rounded(int w,int h,int radius){
        var path=new GraphicsPath();int d=radius*2;path.AddArc(0,0,d,d,180,90);path.AddArc(w-d,0,d,d,270,90);path.AddArc(w-d,h-d,d,d,0,90);path.AddArc(0,h-d,d,d,90,90);path.CloseFigure();return path;
    }
    sealed class StudioButton:Button {

        protected override void OnPaint(PaintEventArgs e){
            var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;g.Clear(Parent.BackColor);
            var fill=!Enabled?Color.FromArgb(47,56,73):ClientRectangle.Contains(PointToClient(MousePosition))?FlatAppearance.MouseOverBackColor:BackColor;
            using(var path=Rounded(Width-1,Height-1,10))using(var brush=new SolidBrush(fill)){
                g.FillPath(brush,path);if(Focused && ShowFocusCues)using(var pen=new Pen(Color.LightSkyBlue,2))g.DrawPath(pen,path);
            }
            TextRenderer.DrawText(g,Text,Font,ClientRectangle,Enabled?Ink:Muted,TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter|TextFormatFlags.NoPrefix);
        }
    }
    static Form Shell(string caption,string step,int height){
        var f=new Form{Text=Title,StartPosition=FormStartPosition.CenterScreen,FormBorderStyle=FormBorderStyle.None,MaximizeBox=false,MinimizeBox=true,BackColor=Night,ForeColor=Ink,Font=TypeFace(14),ClientSize=new Size(660,height),AutoScaleMode=AutoScaleMode.None,AutoScroll=false};
        f.Icon=Icon.ExtractAssociatedIcon(typeof(SetupCheck).Assembly.Location);
        f.SizeChanged+=delegate{using(var shape=Rounded(f.Width,f.Height,18)){var prev=f.Region;f.Region=new Region(shape);if(prev!=null)prev.Dispose();}};
        using(var shape=Rounded(f.Width,f.Height,18))f.Region=new Region(shape);
        var head=new Header{Left=0,Top=0,Width=660,Height=94};
        head.Controls.Add(Copy("浪浪创意工作台",89,20,260,30,20,true));head.Controls.Add(Copy("Walangx Studio    /    Windows x64     "+BuildVersion,90,53,350,24,13));
        MouseEventHandler drag=delegate(object sender,MouseEventArgs e){if(e.Button==MouseButtons.Left){ReleaseCapture();SendMessage(f.Handle,0xA1,(IntPtr)2,IntPtr.Zero);}};
        head.MouseDown+=drag;foreach(Control label in head.Controls)label.MouseDown+=drag;
        var close=new Button{Text="×",AccessibleName="关闭",FlatStyle=FlatStyle.Flat,BackColor=Color.Transparent,ForeColor=Ink,Font=TypeFace(22),Top=12,Left=606,Width=40,Height=40,Cursor=Cursors.Hand,TabIndex=99};
        close.FlatAppearance.BorderSize=0;close.FlatAppearance.MouseOverBackColor=Field;close.Click+=delegate{f.DialogResult=DialogResult.Cancel;f.Close();};head.TabIndex=99;head.Controls.Add(close);
        f.Controls.Add(head);f.Controls.Add(Copy(caption,26,116,515,36,23,true));
        var badge=Copy(step,530,124,102,26,13);badge.TextAlign=ContentAlignment.TopRight;f.Controls.Add(badge);
        f.Controls.Add(new Panel{Left=28,Top=height-84,Width=604,Height=1,BackColor=Color.FromArgb(54,65,84)});
        f.Load+=delegate {using(var g=f.CreateGraphics()){float scale=g.DpiX/96f;if(scale!=1f)f.Scale(new SizeF(scale,scale));}var area=Screen.FromControl(f).WorkingArea;if(f.Width>area.Width-16 || f.Height>area.Height-16)f.AutoScroll=true;f.Size=new Size(Math.Min(f.Width,area.Width-16),Math.Min(f.Height,area.Height-16));CenterToScreenSafe(f);};
        return f;
    }
    static void CenterToScreenSafe(Form f){var a=Screen.FromControl(f).WorkingArea;f.Location=new Point(a.Left+(a.Width-f.Width)/2,a.Top+(a.Height-f.Height)/2);}
    static Button ActionButton(string text,int x,int y,int w,bool primary=false){
        var b=new StudioButton{Text=text,Left=x,Top=y,Width=w,Height=42,FlatStyle=FlatStyle.Flat,ForeColor=Ink,BackColor=primary?Blue:Field,Cursor=Cursors.Hand,Font=TypeFace(14,true),UseVisualStyleBackColor=false};
        b.FlatAppearance.BorderSize=0;b.FlatAppearance.MouseOverBackColor=primary?Color.FromArgb(48,105,230):Color.FromArgb(53,66,88);
        EventHandler round=delegate {int d=b.Height/2;using(var path=new GraphicsPath()){path.AddArc(0,0,d,d,180,90);path.AddArc(b.Width-d,0,d,d,270,90);path.AddArc(b.Width-d,b.Height-d,d,d,0,90);path.AddArc(0,b.Height-d,d,d,90,90);path.CloseFigure();var old=b.Region;b.Region=new Region(path);if(old!=null)old.Dispose();}};
        b.SizeChanged+=round;round(b,EventArgs.Empty);return b;
    }
    static Button Footer(Form f,string yes,string no){
        int y=f.ClientSize.Height-63;var ok=ActionButton(yes,480,y,152,true);var cancel=ActionButton(no,358,y,110);cancel.DialogResult=DialogResult.Cancel;ok.DialogResult=DialogResult.OK;
        ok.TabIndex=90;cancel.TabIndex=91;f.Controls.AddRange(new Control[]{ok,cancel});f.AcceptButton=ok;f.CancelButton=cancel;return ok;
    }
    static TextBox Input(Form f,string label,string value,int top,int index,bool locked=false){
        f.Controls.Add(Copy(label,26,top,600,24,14,true));var frame=new Panel{BackColor=Field,Left=28,Top=top+30,Width=480,Height=42};
        var input=new TextBox{Text=value,AccessibleName=label,ForeColor=Ink,BackColor=Field,BorderStyle=BorderStyle.None,Left=12,Top=11,Width=456,ReadOnly=locked,TabIndex=0};using(var shape=Rounded(frame.Width,frame.Height,10))frame.Region=new Region(shape);frame.SizeChanged+=delegate{using(var shape=Rounded(frame.Width,frame.Height,10)){var prev=frame.Region;frame.Region=new Region(shape);if(prev!=null)prev.Dispose();}};frame.TabIndex=index;frame.Controls.Add(input);f.Controls.Add(frame);return input;
    }
    static Form ScopeForm(bool machine){
        var form=Shell("谁可以使用工作台？","02 / 03",410);
        var one=new RadioButton{Text="仅当前 Windows 用户",Checked=!machine,Left=30,Top=174,Width=580,Height=32,TabIndex=0,ForeColor=Ink,Font=TypeFace(15,true)};
        var all=new RadioButton{Text="这台电脑上的所有用户",Checked=machine,Left=30,Top=248,Width=580,Height=32,TabIndex=1,ForeColor=Ink,Font=TypeFace(15,true)};
        form.Controls.AddRange(new Control[]{one,all,Copy("只为当前账号安装，通常无需管理员权限。",48,208,570,28),Copy("为所有账号安装，Windows 可能要求管理员确认。",48,282,570,28)});
        form.Tag=machine;all.CheckedChanged+=delegate{form.Tag=all.Checked;};Footer(form,"下一步","取消安装");return form;
    }
    static Form FolderForm(string initial,string product){
        var form=Shell("确认安装位置","03 / 03",418);var input=Input(form,"目标文件夹",initial,172,0);input.MaxLength=220;
        var browse=ActionButton("浏览…",520,202,112);browse.TabIndex=1;var hint=Copy("",26,259,604,62);
        var ok=Footer(form,"开始安装","取消安装");
        EventHandler validate=delegate {
            try {
                string raw=input.Text.Trim().TrimEnd('\\');
                if(raw.Length<3 || raw[1]!=':' || raw[2]!='\\' || raw.IndexOfAny(new[]{'"','*','?','|','<','>'})>=0)throw new IOException();
                string dir=Path.GetFullPath(raw);
                if(!String.Equals(dir,initial,StringComparison.OrdinalIgnoreCase) && !String.Equals(Path.GetFileName(dir),product,StringComparison.OrdinalIgnoreCase))dir=Path.Combine(dir,product);
                var disk=new DriveInfo(Path.GetPathRoot(dir));if(!disk.IsReady || dir.Length>220 || File.Exists(dir))throw new IOException();
                var free=disk.AvailableFreeSpace;ok.Enabled=free>=2*InstallBytes;form.Tag=dir;
                hint.Text="可用 "+Math.Floor(free/1048576d)+" MB · 双倍预留需 "+Math.Ceiling(2*InstallBytes/1048576d)+" MB\n"+(!ok.Enabled?"安装已暂停，请清理空间或更换目录。":Existing(dir)?"检测到旧版，将在原目录更新。":dir);
            } catch {ok.Enabled=false;hint.Text="请使用可访问的本地目录，路径长度不超过 220 个字符。";}
        };
        input.TextChanged+=validate;validate(null,EventArgs.Empty);
        browse.Click+=delegate {using(var pick=new FolderBrowserDialog{Description="选择工作台的安装位置",SelectedPath=input.Text})if(pick.ShowDialog(form)==DialogResult.OK)input.Text=Path.Combine(pick.SelectedPath, String.Equals(Path.GetFileName(pick.SelectedPath),product,StringComparison.OrdinalIgnoreCase)?"":product);};
        form.Controls.AddRange(new Control[]{browse,hint});return form;
    }
    static long InstallBytes=450L*1024*1024;
}
