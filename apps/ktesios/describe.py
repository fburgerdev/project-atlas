"""Local, bounded document analysis. Only counts and known topics leave the parser."""
import io, json, re, sys, zipfile
from xml.etree import ElementTree as ET

try:
    import resource
    resource.setrlimit(resource.RLIMIT_AS, (512 << 20, 512 << 20))
except ImportError:
    pass

kind = sys.argv[1]
data = io.BytesIO(sys.stdin.buffer.read())
text = ""
if kind == "pdf":
    from pypdf import PdfReader
    doc = PdfReader(data, strict=False)
    count, unit = len(doc.pages), "page"
    for i in range(min(count, 3)):
        page = doc.pages[i]
        if "/Contents" in page:
            text += " " + page.extract_text()[:10000]
else:
    pattern, unit = {
        "docx": (r"word/document.xml", "paragraph"),
        "pptx": (r"ppt/slides/slide\d+\.xml", "slide"),
        "xlsx": (r"xl/worksheets/sheet\d+\.xml", "sheet")
    }[kind]
    with zipfile.ZipFile(data) as z:
        names = [s for s in z.namelist() if re.fullmatch(pattern, s)]
        count = len(names)
        if "xl/sharedStrings.xml" in z.namelist():
            names.insert(0, "xl/sharedStrings.xml")
        for name in names[:6]:
            if z.getinfo(name).file_size > 4_000_000:
                continue
            root = ET.fromstring(z.read(name))
            if kind == "docx":
                count = sum(e.tag.endswith("}p") for e in root.iter())
            text += " " + " ".join(e.text for e in root.iter() if e.text and e.tag.endswith("}t"))[:20000]

topics = {
    "employment terms": r"arbeitsvertrag|arbeitgeber|arbeitszeit|employment contract",
    "pay and deductions": r"brutto|netto|gehaltsabrechnung|payroll",
    "insurance": r"versicherung|insurance",
    "housing": r"mietvertrag|vermieter|tenant",
    "job applications": r"bewerbung|cover letter|motivationsschreiben",
    "work experience": r"berufserfahrung|work experience|praktikum",
    "academic results": r"leistungspunkte|transcript|abschlussnote|ects",
    "course requirements": r"prüfungsordnung|modulhandbuch|lernergebnisse",
    "probability": r"wahrscheinlichkeit|probability|random variable",
    "statistical analysis": r"statistik|statistics|regression|variance|varianz",
    "linear algebra": r"eigenwert|matrix|matrizen|vektor|linear algebra",
    "calculus": r"ableitung|integral|differential|grenzwert",
    "algorithms": r"algorithm|laufzeit|complexity",
    "programming": r"programmierung|programming|compiler|quellcode",
    "machine learning": r"machine learning|neural network|gradient descent",
    "artificial intelligence": r"artificial intelligence|künstliche intelligenz|ai safety",
    "psychology": r"psycholog|kognition|cognitive",
    "effective altruism": r"effective altruism|effektiver altruismus",
    "animal welfare": r"animal welfare|tierwohl|tierschutz",
    "plant-based food": r"pflanzlich|vegan|plant.based",
    "sustainability": r"nachhaltig|sustainab|klima|emission",
    "event planning": r"veranstaltung|zeitplan|treffpunkt|briefing",
}
matches = sorted(((len(re.findall(p, text, re.I)), k) for k, p in topics.items()), reverse=True)
print(json.dumps(dict(count=count, unit=unit, topics=[k for n, k in matches[:3] if n], text=bool(text.strip()))))
