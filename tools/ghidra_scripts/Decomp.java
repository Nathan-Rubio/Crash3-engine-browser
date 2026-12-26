// Headless: decompile the functions at the addresses in args (or "callees:ADDR"), write to the file in env DECOMP_OUT.
import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.*;
import ghidra.program.model.listing.*;
import ghidra.program.model.address.*;
import java.io.*;
import java.util.*;

public class Decomp extends GhidraScript {
  public void run() throws Exception {
    String[] args = getScriptArgs();
    PrintWriter out = new PrintWriter(new FileWriter(args[0]));
    DecompInterface d = new DecompInterface();
    d.openProgram(currentProgram);
    Set<Function> done = new LinkedHashSet<>();
    for (int i = 1; i < args.length; i++) {
      if (args[i].startsWith("?")) {
        Address x = toAddr(Long.parseLong(args[i].substring(1).replace("0x", ""), 16));
        out.println("// xrefs to " + x);
        for (ghidra.program.model.symbol.Reference r : getReferencesTo(x)) {
          Function g = getFunctionContaining(r.getFromAddress());
          out.println("//   " + r.getFromAddress() + " " + r.getReferenceType() + " in " + (g == null ? "?" : g.getName() + " @ " + g.getEntryPoint()));
        }
        continue;
      }
      boolean callees = args[i].startsWith("+");
      Address a = toAddr(Long.parseLong(args[i].replace("+", "").replace("0x", ""), 16));
      Function f = getFunctionContaining(a);
      if (f == null) { out.println("// no function at " + args[i]); continue; }
      List<Function> list = new ArrayList<>(); list.add(f);
      if (callees) list.addAll(f.getCalledFunctions(monitor));
      for (Function g : list) {
        if (!done.add(g)) continue;
        DecompileResults r = d.decompileFunction(g, 60, monitor);
        out.println("// ===== " + g.getName() + " @ " + g.getEntryPoint());
        out.println(r.decompileCompleted() ? r.getDecompiledFunction().getC() : "// failed: " + r.getErrorMessage());
      }
    }
    out.close();
  }
}
