import xlsxwriter, datetime as dt, sys, re
def Q(tbl, f):
    f = re.sub(r'\[@\[([^\]]+)\]\]', lambda m: f'{tbl}[[#This Row],[{m.group(1)}]]', f)
    return re.sub(r'\[@([A-Za-z ]+)\]', lambda m: f'{tbl}[[#This Row],[{m.group(1)}]]', f)
OUT = sys.argv[1]
D = lambda m, d, y=2026: dt.datetime(y, m, d)
wb = xlsxwriter.Workbook(OUT, {'use_future_functions': True})
wb.formats[0].set_font_name('Arial'); wb.formats[0].set_font_size(10)

NAVY, SLATE, INK, MUTED = '#1F3A5F', '#5B6B7F', '#1F2937', '#6B7280'
CALC_BG, ENTRY_BG = '#F1F3F6', '#FFFFFF'
def F(**k):
    base = {'font_name': 'Arial', 'font_size': 10, 'valign': 'vcenter', 'font_color': INK}
    base.update(k); return wb.add_format(base)
title = F(bold=True, font_size=18, font_color=NAVY)
sub = F(font_color=MUTED, italic=True)
link = F(font_color='#1D4ED8', bold=True, underline=1)
hdr_entry = F(bold=True, font_color='white', bg_color=NAVY, text_wrap=True, align='center', border=1, border_color='#FFFFFF')
hdr_calc = F(bold=True, font_color='white', bg_color=SLATE, text_wrap=True, align='center', border=1, border_color='#FFFFFF')
DATEFMT = 'm/d/yy;;'
e_txt = F(); e_date = F(num_format=DATEFMT, align='center'); e_bold = F(bold=True)
c_txt = F(bg_color=CALC_BG, font_color='#374151'); c_ctr = F(bg_color=CALC_BG, align='center', font_color='#374151')
c_date = F(bg_color=CALC_BG, num_format=DATEFMT, align='center', font_color='#374151')
c_num = F(bg_color=CALC_BG, align='center', num_format='0;-0;;@', font_color='#374151')
c_status = F(bg_color=CALC_BG, bold=True, align='center')
chk = wb.add_format({'checkbox': True, 'align': 'center', 'valign': 'vcenter'})
legend_e = F(bg_color=NAVY, font_color='white', bold=True, align='center')
legend_c = F(bg_color=SLATE, font_color='white', bold=True, align='center')

# status palette: text -> (fill, font)
STATUS = [
 ('Past due - my review',   1, 'Yes', '#F8D7DA', '#9B1C1C'),
 ('Past due - departments', 2, 'Yes', '#FDE2C4', '#9A4B00'),
 ('In my review',           3, 'Yes', '#DCEBFB', '#1D4F91'),
 ('Not started',            4, 'Yes', '#FFF4CC', '#7A5C00'),
 ('Waiting on departments', 5, 'Yes', '#E9E3F7', '#4B3A8C'),
 ('Passed prescreen',       6, 'Yes', '#D5F2EE', '#0F6B5F'),
 ('With applicant',         7, 'Yes', '#ECEEF1', '#4A5563'),
 ('Approved',               None, 'No', '#DDF3E4', '#1E6B3A'),
 ('Plan mod approved',      None, 'No', '#DDF3E4', '#1E6B3A'),
 ('Sent for corrections',   None, 'No', None, '#9CA3AF'),
 ('Closed',                 None, 'No', None, '#9CA3AF'),
 ('No reviews logged',      None, 'No', None, '#9CA3AF'),
]
def status_cf(ws, rng, first_cell):
    for name, _, _, fill, font in STATUS:
        fmt = {'font_color': font, 'bold': True}
        if fill: fmt['bg_color'] = fill
        else: fmt['italic'] = True
        ws.conditional_format(rng, {'type': 'cell', 'criteria': '==', 'value': f'"{name}"', 'format': wb.add_format(fmt)})

sh_dash = wb.add_worksheet('Dashboard')
sh_log = wb.add_worksheet('Review Log')
sh_per = wb.add_worksheet('Permits')
sh_his = wb.add_worksheet('Permit History')
sh_set = wb.add_worksheet('Settings')
sh_how = wb.add_worksheet('How To')
for s, color in [(sh_dash, NAVY), (sh_log, '#2563EB'), (sh_per, '#2563EB'), (sh_his, SLATE), (sh_set, MUTED), (sh_how, MUTED)]:
    s.set_tab_color(color); s.hide_gridlines(2)

# ---------------- Settings ----------------
s = sh_set
s.write('B1', 'Settings', title)
s.write('B2', 'Edit the white cells. Add a permit type by typing in the first empty row under the table — it joins every dropdown automatically.', sub)
TYPES = [('Residential – New Home','No'),('Residential – Addition/Remodel','No'),('Commercial – New Building','Yes'),
         ('Commercial – Alteration','No'),('Pool/Spa','No'),('Deck/Porch','No'),('Accessory Structure','No')]
s.add_table(3, 1, 3+len(TYPES), 2, {'name': 'tblTypes', 'style': 'Table Style Light 1', 'data': [list(t) for t in TYPES],
    'columns': [{'header': 'Permit Type', 'header_format': hdr_entry, 'format': e_txt},
                {'header': 'Prescreen', 'header_format': hdr_entry, 'format': F(align='center')}]})
s.data_validation(4, 2, 200, 2, {'validate': 'list', 'source': ['Yes', 'No']})
s.set_column('A:A', 2); s.set_column('B:B', 34); s.set_column('C:C', 12); s.set_column('D:D', 4)
s.set_column('E:E', 30); s.set_column('F:F', 16); s.set_column('G:G', 4); s.set_column('H:H', 26); s.set_column('I:J', 14)
s.write('E4', 'Stage names', hdr_entry); s.write('F4', '', hdr_entry)
labels = [('Prescreen stage', 'Prescreen', 'LblPre'), ('Main review stage', 'Review', 'LblRev'), ('Plan mod stage', 'Plan Mod', 'LblMod')]
for i, (lab, val, nm) in enumerate(labels):
    s.write(4+i, 4, lab, e_txt); s.write(4+i, 5, val, F(bold=True, border=1, border_color='#CBD5E1'))
    wb.define_name(nm, f'=Settings!$F${5+i}')
s.write('E9', 'Flag "with applicant" after (days)', e_txt); s.write('F9', 60, F(bold=True, align='center', border=1, border_color='#CBD5E1'))
wb.define_name('StaleDays', '=Settings!$F$9')
s.write('E10', 'Plan mods are numbered automatically: Plan Mod 1, Plan Mod 2…', sub)
s.add_table(3, 7, 3+len(STATUS), 9, {'name': 'tblStatus', 'style': 'Table Style Light 1',
    'data': [[n, p, sh] for n, p, sh, _, _ in STATUS],
    'columns': [{'header': 'Status', 'header_format': hdr_calc, 'format': e_txt},
                {'header': 'Dashboard Order', 'header_format': hdr_entry, 'format': F(align='center')},
                {'header': 'Show on Dashboard', 'header_format': hdr_entry, 'format': F(align='center')}]})
status_cf(s, 'H5:H16', 'H5')
s.write('H18', 'Statuses are set automatically. Change the order (1 = top) or hide one from the Dashboard here.', sub)
wb.define_name('PermitTypeList', '=tblTypes[Permit Type]')
wb.define_name('PermitList', '=tblPermits[Permit Number]')

# ---------------- Permits ----------------
p = sh_per
p.write('A1', 'Permits', title)
p.write('A2', 'One row per permit. Add a new permit here once, then log its reviews on the Review Log.', sub)
p.write_formula('A3', '=HYPERLINK("#\'Permits\'!A"&(ROW(tblPermits[#Headers])+ROWS(tblPermits)+1),"➕ Add a permit")', link)
p.write('B3', '', None); p.write('F2', 'You type', legend_e); p.write('G2', 'Automatic', legend_c)
PERMITS = [
 ('Commercial – Alteration', 'C-26-0088', '9 Main St, Suite 200'),
 ('Deck/Porch', 'D-26-0077', '305 Birch Ln'),
 ('Residential – New Home', 'R-26-0333', '1180 Oak Hollow Ct'),
 ('Residential – Addition/Remodel', 'R-26-0398', '418 Maple Dr'),
 ('Commercial – New Building', 'C-26-0101', '1450 Industrial Pkwy'),
 ('Residential – New Home', 'R-26-0412', '22 Elm Ave'),
 ('Pool/Spa', 'P-26-0150', '71 Pine Rd'),
 ('Commercial – New Building', 'C-26-0120', '600 Commerce Blvd'),
]
LS = 'MATCH([@[Last Seq]],tblLog[Seq],0)'
def pull(col):
    return f'=IF([@[Last Seq]]=0,"",IF(INDEX(tblLog[{col}],{LS})="","",INDEX(tblLog[{col}],{LS})))'
pcols = [
 ('Permit Type', None, e_txt, 'e'), ('Permit Number', None, e_bold, 'e'), ('Address', None, e_txt, 'e'),
 ('Closed', None, chk, 'e'), ('Notes', None, e_txt, 'e'),
 ('Prescreen', '=IF([@[Permit Number]]="","",IFERROR(INDEX(tblTypes[Prescreen],MATCH([@[Permit Type]],tblTypes[Permit Type],0)),"No"))', c_ctr, 'c'),
 ('Status', '=IF([@[Permit Number]]="","",IF([@Closed]=TRUE,"Closed",IF([@[Last Seq]]=0,"No reviews logged",INDEX(tblLog[Status],' + LS + '))))', c_status, 'c'),
 ('Stage', pull('Stage'), c_ctr, 'c'),
 ('Round', pull('Round'), c_ctr, 'c'),
 ('Due Date', pull('Due Date'), c_date, 'c'),
 ('Review Started', pull('Review Started'), c_date, 'c'),
 ('My Review Done', pull('My Review Done'), c_date, 'c'),
 ('Depts Done', pull('Depts Done'), c_date, 'c'),
 ('Permit Approved', '=IF([@[Permit Number]]="","",IF(MAXIFS(tblLog[Approved Date],tblLog[Permit Number],[@[Permit Number]],tblLog[Kind],"R")=0,"",MAXIFS(tblLog[Approved Date],tblLog[Permit Number],[@[Permit Number]],tblLog[Kind],"R")))', c_date, 'c'),
 ('Total Reviews', '=IF([@[Permit Number]]="","",COUNTIF(tblLog[Permit Number],[@[Permit Number]]))', c_num, 'c'),
 ('Last Activity', '=IF([@[Last Seq]]=0,"",MAX(MAXIFS(tblLog[Review Started],tblLog[Permit Number],[@[Permit Number]]),MAXIFS(tblLog[My Review Done],tblLog[Permit Number],[@[Permit Number]]),MAXIFS(tblLog[Depts Done],tblLog[Permit Number],[@[Permit Number]]),MAXIFS(tblLog[Approved Date],tblLog[Permit Number],[@[Permit Number]]),MAXIFS(tblLog[Due Date],tblLog[Permit Number],[@[Permit Number]])))', c_date, 'c'),
 ('Days Waiting', '=IF(OR([@Status]="With applicant",[@Status]="Passed prescreen"),TODAY()-[@[Last Activity]],"")', c_num, 'c'),
 ('Days Left', '=IF(AND([@[Due Date]]<>"",OR([@Status]="Not started",[@Status]="In my review",[@Status]="Waiting on departments",[@Status]="Past due - my review",[@Status]="Past due - departments")),[@[Due Date]]-TODAY(),"")', c_num, 'c'),
 ('Priority', '=IFERROR(IF(INDEX(tblStatus[Show on Dashboard],MATCH([@Status],tblStatus[Status],0))="Yes",INDEX(tblStatus[Dashboard Order],MATCH([@Status],tblStatus[Status],0)),""),"")', c_num, 'h'),
 ('Sort Key', '=IF([@Priority]="","",[@Priority]*100000+IF([@[Due Date]]<>"",[@[Due Date]],IF([@[Last Activity]]<>"",[@[Last Activity]],0))+ROW()/100000)', c_txt, 'h'),
 ('Last Seq', '=IF([@[Permit Number]]="",0,MAXIFS(tblLog[Seq],tblLog[Permit Number],[@[Permit Number]]))', c_txt, 'h'),
]
pdata = [[t, n, a, False, None] + [None]*(len(pcols)-5) for t, n, a in PERMITS]
p.add_table(3, 0, 3+len(PERMITS), len(pcols)-1, {'name': 'tblPermits', 'style': 'Table Style Light 1', 'data': pdata,
    'columns': [dict({'header': h, 'format': f, 'header_format': hdr_entry if k == 'e' else hdr_calc}, **({'formula': Q('tblPermits', fm)} if fm else {})) for h, fm, f, k in pcols]})
for r in range(len(PERMITS)):
    p.insert_checkbox(4+r, 3, False, chk)
widths = [30, 14, 26, 8, 22, 10, 22, 12, 7, 10, 10, 10, 10, 11, 9, 10, 9, 8, 8, 10, 8]
for i, w in enumerate(widths):
    p.set_column(i, i, w, None, {'hidden': pcols[i][3] == 'h'})
p.set_row(3, 30); p.freeze_panes(4, 2)
p.data_validation(4, 0, 20000, 0, {'validate': 'list', 'source': '=PermitTypeList', 'error_title': 'Unknown permit type',
    'error_message': 'Pick a type from the list, or add a new type on the Settings sheet.'})
p.data_validation(4, 1, 20000, 1, {'validate': 'custom', 'value': '=COUNTIF($B:$B,B5)=1', 'error_type': 'warning',
    'error_title': 'Duplicate permit number', 'error_message': 'This permit number is already on the list.'})
status_cf(p, 'G5:G20000', 'G5')
p.conditional_format('A5:U20000', {'type': 'formula', 'criteria': '=$D5=TRUE', 'format': wb.add_format({'font_color': '#9CA3AF'})})

# ---------------- Review Log ----------------
l = sh_log
l.write('A1', 'Review Log', title)
l.write('A2', 'One row per review. Type the permit number + dates — stage and round fill in on their own.', sub)
l.write_formula('A3', '=HYPERLINK("#\'Review Log\'!A"&(ROW(tblLog[#Headers])+ROWS(tblLog)+1),"➕ Add a review")', link)
l.write('I2', 'You type', legend_e); l.write('J2', 'Automatic', legend_c)
l.write('C3', 'Gray-striped cells don\'t apply to that round — skip them. Keep rows in the order entered (filtering is fine; please don\'t sort).', sub)
MODN = '([@[Approvals Before]]-IF([@[Has Prescreen]]="Yes",1,0))'
lcols = [
 ('Permit Number', None, e_bold, 'e'), ('Due Date', None, e_date, 'e'), ('Review Started', None, e_date, 'e'),
 ('My Review Done', None, e_date, 'e'), ('Depts Done', None, e_date, 'e'), ('Approved Date', None, e_date, 'e'),
 ('Stage', '=IF([@[Permit Number]]="","",IF([@Kind]="P",LblPre,IF([@Kind]="R",LblRev,LblMod&" "&' + MODN + ')))', c_ctr, 'c'),
 ('Round', '=IF([@[Permit Number]]="","",COUNTIFS(tblLog[Permit Number],[@[Permit Number]],tblLog[Stage],[@Stage],tblLog[Seq],"<="&[@Seq]))', c_ctr, 'c'),
 ('Status', '=IF([@[Permit Number]]="","",IF([@[Approved Date]]<>"",IF([@Kind]="P","Passed prescreen",IF([@Kind]="R","Approved","Plan mod approved")),'
            'IF([@[Is Latest]]="No","Sent for corrections",'
            'IF(AND([@[Due Date]]<>"",[@[My Review Done]]="",TODAY()>[@[Due Date]]),"Past due - my review",'
            'IF(AND([@[Due Date]]<>"",[@[My Review Done]]<>"",[@[Depts Done]]="",[@Kind]<>"P",[@Round]=1,TODAY()>[@[Due Date]]),"Past due - departments",'
            'IF(AND([@[Review Started]]="",[@[My Review Done]]=""),"Not started",'
            'IF([@[My Review Done]]="","In my review",'
            'IF(AND([@Kind]<>"P",[@Round]=1,[@[Depts Done]]=""),"Waiting on departments","With applicant"))))))))', c_status, 'c'),
 ('Address', '=IF([@[Permit Number]]="","",IFERROR(INDEX(tblPermits[Address],MATCH([@[Permit Number]],tblPermits[Permit Number],0)),"⚠ Add to Permits sheet"))', c_txt, 'c'),
 ('Notes', None, e_txt, 'e'),
 ('Seq', '=ROW()', c_txt, 'h'),
 ('Kind', '=IF([@[Permit Number]]="","",IF([@[Has Prescreen]]="Yes",IF([@[Approvals Before]]=0,"P",IF([@[Approvals Before]]=1,"R","M")),IF([@[Approvals Before]]=0,"R","M")))', c_txt, 'h'),
 ('Approvals Before', '=COUNTIFS(tblLog[Permit Number],[@[Permit Number]],tblLog[Seq],"<"&[@Seq],tblLog[Approved Date],"<>")', c_txt, 'h'),
 ('Has Prescreen', '=IFERROR(INDEX(tblPermits[Prescreen],MATCH([@[Permit Number]],tblPermits[Permit Number],0)),"No")', c_txt, 'h'),
 ('Is Latest', '=IF([@[Permit Number]]="","",IF(COUNTIFS(tblLog[Permit Number],[@[Permit Number]],tblLog[Seq],">"&[@Seq])=0,"Yes","No"))', c_txt, 'h'),
 ('History Code', '=IF([@[Permit Number]]="","",IF([@Kind]="P","Pre",IF([@Kind]="R","R","PM"&' + MODN + '&"-"))&[@Round]&" "&IF([@[Review Started]]="","?",TEXT([@[Review Started]],"m/d"))&"–"&IF([@[My Review Done]]="","…",TEXT([@[My Review Done]],"m/d"))&IF([@[Depts Done]]<>""," (depts "&TEXT([@[Depts Done]],"m/d")&")","")&IF([@[Approved Date]]<>"","  ✔ "&TEXT([@[Approved Date]],"m/d"),""))', c_txt, 'h'),
 ('Occurrence', '=IF([@[Permit Number]]="","",COUNTIFS(tblLog[Permit Number],[@[Permit Number]],tblLog[Seq],"<="&[@Seq]))', c_txt, 'h'),
 ('Key', '=[@[Permit Number]]&"|"&[@Occurrence]', c_txt, 'h'),
]
N = None
LOG = [  # permit, due, start, mydone, depts, approved, notes
 ('C-26-0088', D(9,29), D(9,24), D(9,28), D(10,2), N, ''),
 ('D-26-0077', D(9,15), D(9,10), D(9,14), D(9,18), N, 'Left voicemail 10/30'),
 ('C-26-0088', N, D(10,14), D(10,15), N, D(10,20), ''),
 ('R-26-0333', D(11,6), D(11,2), D(11,5), D(11,9), N, ''),
 ('R-26-0398', D(11,10), D(11,5), D(11,9), D(11,12), N, ''),
 ('C-26-0101', D(11,20), D(11,18), D(11,19), N, N, 'Missing site plan'),
 ('R-26-0333', N, D(11,20), D(11,24), N, D(11,30), ''),
 ('R-26-0398', N, D(11,24), D(11,25), N, N, ''),
 ('C-26-0101', N, D(11,25), D(11,26), N, D(11,26), ''),
 ('R-26-0412', D(12,5), D(12,1), D(12,4), N, N, 'Fire still reviewing'),
 ('C-26-0101', D(12,10), D(12,8), N, N, N, ''),
 ('R-26-0398', N, D(12,11), N, N, N, ''),
 ('P-26-0150', D(12,20), D(12,12), D(12,14), N, N, ''),
 ('C-26-0120', D(12,16), N, N, N, N, ''),
 ('C-26-0088', D(12,18), N, N, N, N, 'Revised storefront'),
]
ldata = [list(r[:6]) + [None]*4 + [r[6]] + [None]*(len(lcols)-11) for r in LOG]
l.add_table(3, 0, 3+len(LOG), len(lcols)-1, {'name': 'tblLog', 'style': 'Table Style Light 1', 'data': ldata,
    'columns': [dict({'header': h, 'format': f, 'header_format': hdr_entry if k == 'e' else hdr_calc}, **({'formula': Q('tblLog', fm)} if fm else {})) for h, fm, f, k in lcols]})
widths = [14, 10, 10, 10, 10, 10, 12, 7, 22, 26, 30] + [8]*8
for i, w in enumerate(widths):
    l.set_column(i, i, w, None, {'hidden': lcols[i][3] == 'h'})
l.set_row(3, 30); l.freeze_panes(4, 1)
na = wb.add_format({'pattern': 8, 'fg_color': '#E5E7EB', 'bg_color': '#FFFFFF', 'font_color': '#9CA3AF'})
# Due date only on round 1; Depts only on round 1 of Review / Plan Mod
l.conditional_format('B5:B20000', {'type': 'formula', 'criteria': '=AND($A5<>"",$H5>1)', 'format': na})
l.conditional_format('E5:E20000', {'type': 'formula', 'criteria': '=AND($A5<>"",OR($H5>1,$M5="P"))', 'format': na})
status_cf(l, 'I5:I20000', 'I5')
l.conditional_format('J5:J20000', {'type': 'text', 'criteria': 'begins with', 'value': '⚠', 'format': wb.add_format({'font_color': '#B91C1C', 'bold': True})})
l.data_validation(4, 0, 20000, 0, {'validate': 'list', 'source': '=PermitList', 'show_error': False})
for c in range(1, 6):
    l.data_validation(4, c, 20000, c, {'validate': 'date', 'criteria': '>', 'value': dt.datetime(2000,1,1),
        'error_title': 'Date needed', 'error_message': 'Type a date like 12/14 or 12/14/26.'})

# ---------------- Dashboard ----------------
d = sh_dash
d.write('B1', 'Active Permits', title)
d.write_formula('B2', '="As of "&TEXT(TODAY(),"dddd, mmmm d, yyyy")&"   ·   sorted by what needs attention first"', sub)
tiles = [('Past due – my review', '"Past due - my review"', '#F8D7DA', '#9B1C1C'),
         ('Past due – departments', '"Past due - departments"', '#FDE2C4', '#9A4B00'),
         ('In my review', '"In my review"', '#DCEBFB', '#1D4F91'),
         ('Not started', '"Not started"', '#FFF4CC', '#7A5C00'),
         ('Waiting on depts', '"Waiting on departments"', '#E9E3F7', '#4B3A8C'),
         ('With applicant', '"With applicant"', '#ECEEF1', '#4A5563'),
         ('Total active', None, NAVY, '#FFFFFF')]
for i, (lab, crit, bg, fg) in enumerate(tiles):
    c0 = 1 + i*2
    d.merge_range(3, c0, 3, c0+1, lab, F(bg_color=bg, font_color=fg, bold=True, align='center', font_size=9))
    fml = f'=COUNTIF(tblPermits[Status],{crit})' if crit else '=COUNT(tblPermits[Sort Key])'
    d.merge_range(4, c0, 4, c0+1, '', F(bg_color=bg, font_color=fg, bold=True, align='center', font_size=22))
    d.write_formula(4, c0, fml, F(bg_color=bg, font_color=fg, bold=True, align='center', font_size=22))
d.set_row(3, 18); d.set_row(4, 36)
HR = 6  # header row index (row 7)
heads = ['#', 'Open', 'Permit Number', 'Type', 'Address', 'Stage', 'Rnd', 'Status', 'Due', 'Days Left', 'Started', 'My Review Done', 'Depts Done', 'Days w/ Applicant', 'Review History']
for c, h in enumerate(heads):
    d.write(HR, c, h, hdr_entry)
d.set_row(HR, 30)
ROWS = 300
row_txt = F(); row_ctr = F(align='center'); row_date = F(align='center', num_format=DATEFMT); row_b = F(bold=True)
row_num = F(align='center', num_format='0;-0;0'); row_link = F(font_color='#1D4ED8', underline=1, align='center')
row_hist = F(font_color='#4B5563', font_size=9)
for k in range(ROWS):
    r = HR + 1 + k; R = r + 1
    d.write_formula(r, 0, f'=IFERROR(MATCH(SMALL(tblPermits[Sort Key],{k+1}),tblPermits[Sort Key],0),"")')
    g = lambda col: f'INDEX(tblPermits[{col}],$A{R})'
    d.write_formula(r, 1, f'=IF($A{R}="","",HYPERLINK("#\'Review Log\'!A"&{g("Last Seq")},"Open ›"))', row_link)
    d.write_formula(r, 2, f'=IF($A{R}="","",{g("Permit Number")})', row_b)
    d.write_formula(r, 3, f'=IF($A{R}="","",{g("Permit Type")})', row_txt)
    d.write_formula(r, 4, f'=IF($A{R}="","",{g("Address")})', row_txt)
    d.write_formula(r, 5, f'=IF($A{R}="","",{g("Stage")})', row_ctr)
    d.write_formula(r, 6, f'=IF($A{R}="","",{g("Round")})', row_ctr)
    d.write_formula(r, 7, f'=IF($A{R}="","",{g("Status")})', F(bold=True, align='center'))
    d.write_formula(r, 8, f'=IF($A{R}="","",IF({g("Days Left")}="","",{g("Due Date")}))', row_date)
    for c, col in [(10, 'Review Started'), (11, 'My Review Done'), (12, 'Depts Done')]:
        d.write_formula(r, c, f'=IF($A{R}="","",IF({g(col)}="","",{g(col)}))', row_date)
    d.write_formula(r, 9, f'=IF($A{R}="","",IF({g("Days Left")}="","",{g("Days Left")}))', row_num)
    d.write_formula(r, 13, f'=IF($A{R}="","",IF({g("Days Waiting")}="","",{g("Days Waiting")}))', row_num)
    d.write_dynamic_array_formula(r, 14, r, 14, f'=IF($A{R}="","",TEXTJOIN("   ·   ",TRUE,IF(tblLog[Permit Number]=$C{R},tblLog[History Code],"")))', row_hist)
last = HR + ROWS + 1
rng = f'B8:O{last}'
status_cf(d, f'H8:H{last}', 'H8')
d.conditional_format(f'J8:J{last}', {'type': 'formula', 'criteria': '=AND($J8<>"",$J8<0)', 'format': wb.add_format({'font_color': '#B91C1C', 'bold': True})})
d.conditional_format(f'J8:J{last}', {'type': 'formula', 'criteria': '=AND($J8<>"",$J8>=0,$J8<=2)', 'format': wb.add_format({'font_color': '#B45309', 'bold': True})})
d.conditional_format(f'N8:N{last}', {'type': 'formula', 'criteria': '=AND($N8<>"",$N8>=StaleDays)', 'format': wb.add_format({'font_color': '#B45309', 'bold': True, 'bg_color': '#FEF3C7'})})
d.conditional_format(rng, {'type': 'formula', 'criteria': '=AND($A8<>"",MOD(ROW(),2)=0)', 'format': wb.add_format({'bg_color': '#F8FAFC'})})
d.conditional_format(rng, {'type': 'formula', 'criteria': '=$A8<>""', 'format': wb.add_format({'bottom': 1, 'bottom_color': '#E5E7EB'})})
for c, w in enumerate([3, 7, 13, 26, 24, 11, 5, 22, 9, 8, 9, 9, 9, 10, 70]):
    d.set_column(c, c, w, None, {'hidden': c == 0})
d.freeze_panes(HR+1, 3)
d.write(HR+ROWS+2, 2, 'Days Left in red = past due · amber = due within 2 days · Days w/ Applicant highlighted once it passes the limit on Settings.', sub)

# ---------------- Permit History ----------------
h = sh_his
h.write('B1', 'Permit History', title)
h.write('B2', 'Type or pick a permit number in the yellow box to see every review laid out.', sub)
h.write('B4', 'Permit Number', F(bold=True))
h.merge_range('C4:D4', '', F(bg_color='#FEF9C3', bold=True, font_size=12, border=2, border_color='#CA8A04'))
h.write('C4', 'R-26-0398', F(bg_color='#FEF9C3', bold=True, font_size=12, border=2, border_color='#CA8A04'))
h.data_validation('C4', {'validate': 'list', 'source': '=PermitList', 'show_error': False})
PM = 'MATCH($C$4,tblPermits[Permit Number],0)'
info = [('Type', 'Permit Type', None), ('Address', 'Address', None), ('Status', 'Status', None), ('Permit Approved', 'Permit Approved', DATEFMT)]
for i, (lab, col, nf) in enumerate(info):
    h.write(5+i, 1, lab, F(font_color=MUTED))
    fmt = F(bold=True, num_format=nf) if nf else F(bold=True)
    h.write_formula(5+i, 2, f'=IFERROR(IF(INDEX(tblPermits[{col}],{PM})="","—",INDEX(tblPermits[{col}],{PM})),"Not found")', fmt)
status_cf(h, 'C8', 'C8')
HH = 10
hh = ['#', 'Stage', 'Round', 'Due', 'Started', 'My Review Done', 'Depts Done', 'Approved', 'Days in My Review', 'Status', 'Notes', 'Open']
for c, t in enumerate(hh):
    h.write(HH, c, t, hdr_entry)
h.set_row(HH, 30)
for k in range(60):
    r = HH + 1 + k; R = r + 1
    h.write_formula(r, 0, f'=IFERROR(MATCH($C$4&"|"&{k+1},tblLog[Key],0),"")')
    g = lambda col: f'INDEX(tblLog[{col}],$A{R})'
    h.write_formula(r, 1, f'=IF($A{R}="","",{g("Stage")})', F(bold=True))
    h.write_formula(r, 2, f'=IF($A{R}="","",{g("Round")})', row_ctr)
    for c, col in [(3, 'Due Date'), (4, 'Review Started'), (5, 'My Review Done'), (6, 'Depts Done'), (7, 'Approved Date')]:
        h.write_formula(r, c, f'=IF($A{R}="","",IF({g(col)}="","",{g(col)}))', row_date)
    h.write_formula(r, 8, f'=IF(OR($E{R}="",$F{R}=""),"",$F{R}-$E{R})', row_num)
    h.write_formula(r, 9, f'=IF($A{R}="","",{g("Status")})', F(bold=True, align='center'))
    h.write_formula(r, 10, f'=IF($A{R}="","",IF({g("Notes")}="","",{g("Notes")}))', row_txt)
    h.write_formula(r, 11, f'=IF($A{R}="","",HYPERLINK("#\'Review Log\'!A"&{g("Seq")},"Open ›"))', row_link)
hl = HH + 61
status_cf(h, f'J12:J{hl}', 'J12')
h.conditional_format(f'B12:L{hl}', {'type': 'formula', 'criteria': '=$A12<>""', 'format': wb.add_format({'bottom': 1, 'bottom_color': '#E5E7EB'})})
for c, w in enumerate([3, 16, 7, 9, 9, 10, 10, 10, 10, 22, 34, 7]):
    h.set_column(c, c, w, None, {'hidden': c == 0})
h.set_column('A:A', 3, None, {'hidden': True})

# ---------------- How To ----------------
w = sh_how
w.set_column('A:A', 2); w.set_column('B:B', 28); w.set_column('C:C', 95)
w.write('B1', 'How to use this tracker', title)
steps = [
 ('New permit comes in', 'Permits sheet → click "➕ Add a permit" → pick the Type, type the Permit Number and Address.\nThen Review Log → "➕ Add a review" → type the Permit Number and the Due Date.'),
 ('Start / finish a review', 'Type the date in Review Started, then later in My Review Done. Dashboard → "Open ›" jumps straight to the permit\'s current row.'),
 ('Departments finish (round 1)', 'Type the date in Depts Done. That stops the "Past due – departments" flag.'),
 ('Approved', 'Type the date in Approved Date on that row. For a prescreen, Approved Date = it passed prescreen.'),
 ('Comes back for re-review', 'Review Log → "➕ Add a review" → Permit Number + Review Started (later My Review Done). Round number fills itself in.'),
 ('Prescreen → full review', 'After you enter the prescreen Approved Date, the next row you add for that permit automatically becomes "Review", round 1 — give it its own Due Date.'),
 ('Plan mod comes in', 'Same as a re-review, but type a Due Date. Because the permit is already approved, it becomes "Plan Mod 1" (then Plan Mod 2, …) automatically.'),
 ('Applicant disappears', 'Permits sheet → tick Closed. It drops off the Dashboard but keeps its history.'),
 ('Add a permit type', 'Settings → type it in the first empty row under the Permit Type table, and set Prescreen to Yes/No.'),
 ('See a permit\'s full history', 'Permit History sheet → type the number in the yellow box. The Dashboard\'s last column also shows a one-line history.'),
 ('Colors', 'Navy headers = you type. Gray headers/cells = automatic, don\'t type there. Striped cells = not used for that round.'),
 ('Sample data', 'The sample permits show every status. Delete their rows on Review Log and Permits (right-click → Delete → Table Rows) when you\'re ready.'),
]
w.write('B3', 'When…', hdr_entry); w.write('C3', 'Do this', hdr_entry)
for i, (a, b) in enumerate(steps):
    w.write(3+i, 1, a, F(bold=True, text_wrap=True, valign='top', bottom=1, bottom_color='#E5E7EB'))
    w.write(3+i, 2, b, F(text_wrap=True, valign='top', bottom=1, bottom_color='#E5E7EB'))
    w.set_row(3+i, 30 if '\n' in b or len(b) > 95 else 18)

for s_ in (sh_dash, sh_log, sh_per, sh_his, sh_set, sh_how):
    s_.set_landscape(); s_.fit_to_pages(1, 0); s_.set_paper(1); s_.set_margins(0.4, 0.4, 0.5, 0.5)
d.print_area(f'A1:O{HR+40}'); l.print_area('A1:K40'); p.print_area('A1:R30'); h.print_area('A1:L30')
d.activate()
wb.close()
print('ok')
