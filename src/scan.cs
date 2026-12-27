// Fast Windows folder scanner, compiled on the fly by Windows PowerShell (Add-Type).
// It only lists directories. It never opens, changes or deletes a file.
// Directory listings already contain sizes and dates, so nothing has to be opened, and
// totals are added up here so that only one short line per folder goes back to Node.
//
// Output, tab separated: D folder, S folder size, F large file, X file type, E error, L skipped links, Z end.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class DiskScout {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct FindData {
    public uint Attributes;
    public uint CreatedLow, CreatedHigh, AccessedLow, AccessedHigh, WrittenLow, WrittenHigh;
    public uint SizeHigh, SizeLow, ReparseTag, Reserved;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string ShortName;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr FindFirstFileExW(string path, int level, out FindData data, int op, IntPtr filter, int flags);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool FindNextFileW(IntPtr handle, out FindData data);
  [DllImport("kernel32.dll")] static extern bool FindClose(IntPtr handle);
  [DllImport("kernel32.dll")] static extern bool SetErrorMode(uint mode);

  const uint Directory = 0x10, Reparse = 0x400, Offline = 0x1000, RecallOnOpen = 0x40000, RecallOnRead = 0x400000;
  const uint Symlink = 0xA000000C, Junction = 0xA0000003;
  const int NoMoreFiles = 18, FileNotFound = 2;
  static readonly IntPtr Invalid = new IntPtr(-1);

  class Folder { public int Id; public string Path; }
  class BigFile { public int Folder; public long Size, Written; public bool Online; public string Name; }

  static readonly Stack<Folder> queue = new Stack<Folder>();
  static readonly List<BigFile> bigFiles = new List<BigFile>();
  static readonly Dictionary<string, long> types = new Dictionary<string, long>();
  static TextWriter output;
  static int pending, nextId, links, keep;

  public static void Run(string[] roots, int keepFiles, int threads) {
    SetErrorMode(1);
    keep = keepFiles;
    output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false), 1 << 16);
    foreach (string root in roots) queue.Push(new Folder { Id = nextId++, Path = root.StartsWith(@"\\") ? @"\\?\UNC\" + root.Substring(2) : @"\\?\" + root });
    pending = roots.Length;
    var workers = new Thread[threads];
    for (int i = 0; i < threads; i++) { workers[i] = new Thread(Work, 1 << 18); workers[i].Start(); }
    foreach (Thread t in workers) t.Join();

    Trim(bigFiles);
    foreach (BigFile f in bigFiles) output.Write("F\t" + f.Folder + "\t" + f.Size + "\t" + f.Written + "\t" + (f.Online ? 1 : 0) + "\t" + f.Name + "\n");
    foreach (var t in types) output.Write("X\t" + t.Value + "\t" + t.Key + "\n");
    output.Write("L\t" + links + "\nZ\n");
    output.Flush();
  }

  static void Trim(List<BigFile> files) {
    files.Sort((a, b) => b.Size.CompareTo(a.Size));
    if (files.Count > keep) files.RemoveRange(keep, files.Count - keep);
  }

  static string Clean(string name) { return name.IndexOfAny(new[] { '\t', '\n', '\r' }) < 0 ? name : name.Replace('\t', '?').Replace('\n', '?').Replace('\r', '?'); }

  static void Work() {
    var mine = new List<BigFile>();
    var myTypes = new Dictionary<string, long>();
    var found = new List<KeyValuePair<int, string>>();
    var text = new StringBuilder();
    while (true) {
      Folder folder;
      lock (queue) {
        while (queue.Count == 0) {
          if (pending == 0) {
            lock (bigFiles) {
              bigFiles.AddRange(mine);
              foreach (var t in myTypes) { long n; types.TryGetValue(t.Key, out n); types[t.Key] = n + t.Value; }
            }
            return;
          }
          Monitor.Wait(queue);
        }
        folder = queue.Pop();
      }
      found.Clear();
      text.Clear();
      try { List(folder, mine, myTypes, found, text); }
      catch (Exception e) { text.Append("E\t" + e.GetType().Name + "\t" + Clean(folder.Path) + "\n"); }
      // The parent line is written before its children can be picked up, so Node always knows the parent.
      if (text.Length > 0) lock (output) output.Write(text.ToString());
      lock (queue) {
        foreach (var f in found) queue.Push(new Folder { Id = f.Key, Path = f.Value });
        pending += found.Count - 1;
        if (pending == 0 || found.Count > 1) Monitor.PulseAll(queue);
        else if (found.Count == 1) Monitor.Pulse(queue);
      }
    }
  }

  static void List(Folder folder, List<BigFile> mine, Dictionary<string, long> myTypes, List<KeyValuePair<int, string>> found, StringBuilder text) {
    FindData d;
    string prefix = folder.Path.EndsWith("\\") ? folder.Path : folder.Path + "\\";
    IntPtr handle = FindFirstFileExW(prefix + "*", 1, out d, 0, IntPtr.Zero, 2);
    if (handle == Invalid) {
      int code = Marshal.GetLastWin32Error();
      if (code != FileNotFound) text.Append("E\t" + code + "\t" + Clean(folder.Path) + "\n");
      return;
    }
    long size = 0, online = 0;
    int files = 0;
    try {
      do {
        bool link = (d.Attributes & Reparse) != 0 && (d.ReparseTag == Symlink || d.ReparseTag == Junction);
        if ((d.Attributes & Directory) != 0) {
          if (d.Name == "." || d.Name == "..") continue;
          if (link) { Interlocked.Increment(ref links); continue; }
          int id = Interlocked.Increment(ref nextId) - 1;
          text.Append("D\t" + id + "\t" + folder.Id + "\t" + Clean(d.Name) + "\n");
          found.Add(new KeyValuePair<int, string>(id, prefix + d.Name));
          continue;
        }
        if (link) { Interlocked.Increment(ref links); continue; }
        long bytes = ((long)d.SizeHigh << 32) | d.SizeLow;
        bool cloud = (d.Attributes & (Offline | RecallOnOpen | RecallOnRead)) != 0;
        size += bytes;
        files++;
        if (cloud) online += bytes;
        int dot = d.Name.LastIndexOf('.');
        string type = dot > 0 ? d.Name.Substring(dot).ToLowerInvariant() : "(none)";
        long n;
        myTypes.TryGetValue(type, out n);
        myTypes[type] = n + bytes;
        if (keep > 0 && bytes > 0) {
          long written = ((long)d.WrittenHigh << 32) | d.WrittenLow;
          mine.Add(new BigFile { Folder = folder.Id, Size = bytes, Written = written / 10000 - 11644473600000, Online = cloud, Name = Clean(d.Name) });
          if (mine.Count > keep * 4) Trim(mine);
        }
      } while (FindNextFileW(handle, out d));
      int end = Marshal.GetLastWin32Error();
      if (end != NoMoreFiles) text.Append("E\t" + end + "\t" + Clean(folder.Path) + "\n");
    } finally { FindClose(handle); }
    if (files > 0) text.Append("S\t" + folder.Id + "\t" + size + "\t" + files + "\t" + online + "\n");
  }
}
