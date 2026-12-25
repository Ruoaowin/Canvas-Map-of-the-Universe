using System;
using System.IO;
using System.Diagnostics;
using System.Windows.Forms;
using System.Drawing;
using System.Threading;
using Microsoft.Win32;

internal static partial class SetupCheck {
    const string Title = "浪浪创意工作台安装";
    const string Revision = "2026-12-18.1";
    static string exe;
    static bool Existing(string path) {
        try {
            if (String.IsNullOrWhiteSpace(path) || path.Length < 4 || path[1] != ':' || path[2] != '\\') return false;
            var dir = new DirectoryInfo(path);
            if (!dir.Exists || dir.Parent == null || !String.Equals(dir.FullName.TrimEnd('\\'),path.TrimEnd('\\'),StringComparison.OrdinalIgnoreCase)) return false;
            return File.Exists(Path.Combine(path,exe)) && File.Exists(Path.Combine(path,"resources","app.asar")) &&
                (File.Exists(Path.Combine(path,"resources","studio-install.txt")) || File.Exists(Path.Combine(path,"Uninstall "+exe)));
        } catch { return false; }
    }
    static string Read(RegistryKey key,string field) { return key == null ? "" : Convert.ToString(key.GetValue(field,"")); }
    static string Locate(RegistryHive hive,string key,string uninstall,out bool stale) {
        stale=false;
        foreach(var view in new[]{RegistryView.Registry64,RegistryView.Registry32}) {
            using(var root=RegistryKey.OpenBaseKey(hive,view))
            using(var app=root.OpenSubKey(key))
            using(var entry=root.OpenSubKey(uninstall)) {
                foreach(var value in new[]{Read(app,"InstallLocation"),Read(entry,"InstallLocation"),Read(entry,"DisplayIcon"),Read(entry,"UninstallString")}) {
                    if(String.IsNullOrWhiteSpace(value)) continue;
                    stale=true;
                    try {
                        string path=value.Trim();
                        if(path.StartsWith("\"")) path=path.Split('"')[1];
                        int end=path.LastIndexOf(".exe",StringComparison.OrdinalIgnoreCase);
                        if(end>=0 && !Directory.Exists(path)) path=Path.GetDirectoryName(path.Substring(0,end+4));
                        if(Existing(path)) return path.TrimEnd('\\');
                    } catch { }
                }
            }
        }
        return "";
    }
    static bool ExitOld(string path,bool silent) {
        if(!Existing(path)) return true;
        var target=Path.Combine(path,exe);
        for(;;) {
            bool running=false;
            foreach(var p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(exe))) using(p) {
                try {
                    if(p.HasExited || !String.Equals(p.MainModule.FileName,target,StringComparison.OrdinalIgnoreCase)) continue;
                    running=true;
                    if(!silent && p.MainWindowHandle!=IntPtr.Zero) {
                        if(MessageBox.Show("检测到正在运行的工作台。请先保存项目和草稿。\n\n"+target+"\n\n点击确定将请求关闭旧版。若出现关闭选项，请选择退出程序。",Title,MessageBoxButtons.OKCancel,MessageBoxIcon.Information)!=DialogResult.OK) return false;
                        p.CloseMainWindow(); p.WaitForExit(5000);
                    }
                } catch (InvalidOperationException) { } catch (System.ComponentModel.Win32Exception) { }
            }
            if(running) {
                Thread.Sleep(350);
                running=false;
                foreach(var p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(exe))) using(p) {
                    try { if(!p.HasExited && String.Equals(p.MainModule.FileName,target,StringComparison.OrdinalIgnoreCase)) running=true; }
                    catch(InvalidOperationException) { } catch(System.ComponentModel.Win32Exception) { }
                }
            }
            if(!running) {
                try { using(File.Open(target,FileMode.Open,FileAccess.Read,FileShare.None)) return true; } catch(IOException) { }
            }
            if(silent || MessageBox.Show("旧版仍在运行。请保存工作，从系统托盘右键选择「退出程序」，再点重试。",Title,MessageBoxButtons.RetryCancel,MessageBoxIcon.Warning)!=DialogResult.Retry) return false;
        }
    }
    static Form CreateTermsForm() {
            var form=Shell("阅读并确认使用条款","01 / 03",548);
            var next=Footer(form,"同意并继续","取消安装");next.Enabled=false;
            string[] labels={"我同意免责条款","我同意安全、绿色、健康使用条款","我同意仅限自用、禁止售卖条款"};
            string[] copy={"生成内容可能出现错误。请自行核实内容、素材授权与第三方服务费用，并对使用和发布行为负责。依法应由软件提供方承担的责任不受影响。","请合法使用素材与模型服务，保护隐私和知识产权。不得用于诈骗、侵害他人权益、传播违法有害内容或危害网络安全。","本软件仅供使用者自用。未经权利人许可，不得出售、转售、出租、收费分发软件或将软件打包搭售。生成作品的使用按素材授权和模型服务条款执行。"};
            var boxes=new CheckBox[3];
            for(int i=0;i<3;i++) {
                int top=163+i*98;
                boxes[i]=new CheckBox{Text=labels[i],Font=TypeFace(15,true),ForeColor=Ink,Left=29,Top=top,Width=600,Height=28,TabIndex=i};
                boxes[i].CheckedChanged+=delegate {next.Enabled=Array.TrueForAll(boxes,b=>b!=null && b.Checked);};
                form.Controls.Add(boxes[i]);form.Controls.Add(Copy(copy[i],47,top+32,580,62,13));
            }
            return form;
    }
    static bool Consent() {
        using(var form=CreateTermsForm()) {
            return form.ShowDialog()==DialogResult.OK && ((Button)form.AcceptButton).Enabled;
        }
    }
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool RegisterHotKey(IntPtr hwnd,int id,uint modifiers,uint key);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool UnregisterHotKey(IntPtr hwnd,int id);
    const string LinkTag="浪浪创意工作台 · 安装版";
    static string LinkPath(string folder,string name) {
        name=name.Trim();
        if(name.Length==0 || name.Length>70 || name.EndsWith(".") || name.IndexOfAny(Path.GetInvalidFileNameChars())>=0 ||
            System.Text.RegularExpressions.Regex.IsMatch(name,@"(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)|\.lnk$")) throw new ArgumentException("请输入有效的快捷方式名称，无需填写 .lnk。");
        return Path.Combine(folder,name+".lnk");
    }
    static void CreateLink(string folder,string target,string name,string hotkey) {
        string path=LinkPath(folder,name);
        if(!File.Exists(target)) throw new IOException("未找到已安装的工作台。");
        if(File.Exists(path)||Directory.Exists(path)) throw new IOException("已有同名快捷方式，请换一个名称。");
        if(hotkey!="") {
            if(!System.Text.RegularExpressions.Regex.IsMatch(hotkey,@"^Ctrl\+Alt\+(Shift\+)?[A-Z0-9]$"))throw new ArgumentException("请使用 Ctrl + Alt + 字母或数字，可加 Shift。");
            if(hotkey=="Ctrl+Alt+Shift+W" || !RegisterHotKey(IntPtr.Zero,0x4251,hotkey.Contains("Shift")?7u:3u,hotkey[hotkey.Length-1]))throw new ArgumentException("此快捷键已占用，请换一个或清除快捷键。");
            UnregisterHotKey(IntPtr.Zero,0x4251);
        }
        string temp=Path.Combine(folder,".wx-"+Guid.NewGuid().ToString("N")+".lnk");
        try {
            dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic link=shell.CreateShortcut(temp);
            link.TargetPath=target;link.WorkingDirectory=Path.GetDirectoryName(target);link.IconLocation=target+",0";link.Description=LinkTag;
            if(hotkey!="")link.Hotkey=hotkey;
            link.Save();
            File.Move(temp,path);
            File.AppendAllText(Path.Combine(Path.GetDirectoryName(target),"resources","studio-links.txt"),name.Trim()+Environment.NewLine);
        } finally { if(File.Exists(temp))File.Delete(temp); }
    }
    static void RemoveLinks(string folder,string target) {
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        string manifest=Path.Combine(Path.GetDirectoryName(target),"resources","studio-links.txt");
        if(!File.Exists(manifest))return;
        foreach(string name in File.ReadLines(manifest)) try {
            string path=LinkPath(folder,name);
            if(!File.Exists(path)||(File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)continue;
            dynamic link=shell.CreateShortcut(path);
            if(link.Description==LinkTag && String.Equals((string)link.TargetPath,target,StringComparison.OrdinalIgnoreCase) && link.Arguments=="") File.Delete(path);
        }catch { }
    }
    static Form ShortcutForm(string folder,string target) {
        var form=Shell("安装完成","桌面快捷方式",520);
        var name=Input(form,"快捷方式名称","浪浪创意工作台（安装版）",166,0);name.MaxLength=70;name.Parent.Width=604;name.Width=580;
        var key=Input(form,"启动快捷键（可选）","",254,1,true);
        var reset=ActionButton("清除",520,284,112);reset.TabIndex=2;
        var help=Copy("按字母或数字自动组合 Ctrl + Alt，可加 Shift。留空则不设热键。",26,338,604,46);
        var save=Footer(form,"创建并完成","跳过");save.DialogResult=DialogResult.None;
        var launch=new CheckBox{Text="完成后启动工作台",Checked=true,Left=29,Top=388,Width=590,Height=32,TabIndex=3,ForeColor=Ink};
        form.Tag=true;launch.CheckedChanged+=delegate{form.Tag=launch.Checked;};
        key.KeyDown+=(sender,e)=>{
            if(e.KeyCode==Keys.Tab || e.KeyCode==Keys.Escape)return;
            e.SuppressKeyPress=true;
            if(e.KeyCode==Keys.Delete || e.KeyCode==Keys.Back)key.Clear();
            if((e.KeyValue>=65 && e.KeyValue<=90)||(e.KeyValue>=48 && e.KeyValue<=57))key.Text="Ctrl+Alt+"+(e.Shift?"Shift+":"")+(char)e.KeyValue;
        };
        reset.Click+=delegate { key.Clear();key.Focus(); };
        save.Click+=delegate {
            try {CreateLink(folder,target,name.Text,key.Text);form.DialogResult=DialogResult.OK;}
            catch(Exception e){help.ForeColor=Color.LightSalmon;help.Text=e.Message;}
        };
        form.Controls.AddRange(new Control[]{reset,help,launch});return form;
    }
    [STAThread] static int Main(string[] args) {
        Application.EnableVisualStyles();
        if(args.Length>0 && args[0].StartsWith("v")) {BuildVersion=args[0];args=Array.FindAll(args,x=>x!=BuildVersion);}
        if(args.Length>4 && args[0]=="folder")exe=args[4];
        if(args.Length>=3 && args[0]=="space") {
            try {
                long kb=long.Parse(args[2]);if(kb<=0)return 112;
                long required=checked(kb*2048L);
                foreach(var path in new[]{args[1],Path.GetTempPath(),Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)}) {
                    var disk=new DriveInfo(Path.GetPathRoot(Path.GetFullPath(path)));
                    if(!disk.IsReady || disk.AvailableFreeSpace<required)return 112;
                }
                return 0;
            }catch{return 112;}
        }
        if(args.Length>0 && args[0]=="scope") {
            using(var view=ScopeForm(args[1]=="all"))return view.ShowDialog()!=DialogResult.OK?2:((bool)view.Tag?11:10);
        }
        if(args.Length>0 && args[0]=="folder") {
            long kb;if(long.TryParse(args[3],out kb)&&kb>0)InstallBytes=kb*1024;
            using(var view=FolderForm(args[1],args[2])) {
                if(view.ShowDialog()!=DialogResult.OK)return 2;
                File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"target.ini"),"[Install]\r\nPath="+view.Tag+"\r\n",System.Text.Encoding.Unicode);return 0;
            }
        }
        try {
            if(args.Length==3 && (args[0]=="shortcut" || args[0]=="remove-shortcut")) {
                try {
                    if(args[0]=="shortcut") { using(var dialog=ShortcutForm(args[1],args[2])) {dialog.ShowDialog();return (bool)dialog.Tag?12:0;} }
                    else RemoveLinks(args[1],args[2]);
                    return 0;
                }catch {return 4;}
            }
            exe=args[0];
            if(args[1]=="check") return ExitOld(args[2],args[3]=="silent")?0:2;
            string key=args[1],uninstall=args[2];bool userMissing,machineMissing;
            string user=Locate(RegistryHive.CurrentUser,key,uninstall,out userMissing),machine=Locate(RegistryHive.LocalMachine,key,uninstall,out machineMissing);
            bool silent=args[3]=="silent",inner=args[4]=="inner";
            if(!inner && !ExitOld(user,silent)) return 2;
            if(!ExitOld(machine,silent))return 2;
            if(!inner && user=="" && machine=="" && (userMissing || machineMissing)) {
                if(silent || MessageBox.Show("未找到登记的旧安装目录。请检查原磁盘是否在线。继续后请手动选择安装位置。",Title,MessageBoxButtons.OKCancel,MessageBoxIcon.Warning)!=DialogResult.OK)return 2;
            }
            using(var settings=Registry.CurrentUser.CreateSubKey(key+"-SetupConsent")) {
                if(!inner && (!silent || (user=="" && machine=="") || Read(settings,"Version")!=Revision)) {
                    if(!Environment.UserInteractive || !Consent())return 2;
                    settings.SetValue("Version",Revision);
                }
            }
            File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"location.ini"),"[Install]\r\nUser="+user+"\r\nMachine="+machine+"\r\n",System.Text.Encoding.Unicode);
            return 0;
        } catch(Exception e){MessageBox.Show("安装前检查失败，请确认文件权限后重试。\n"+e.Message,Title);return 3;}
    }
}
