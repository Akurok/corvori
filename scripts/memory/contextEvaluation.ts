import { contextCases } from './conversations'

// Keep these topics, notes and prompts separate from candidate selection.
const profile = contextCases({
  fruit: {
    note: 'The user likes mangoes best out of all fruits.',
    direct: 'Which fruit is my favourite?',
    recallLead:
      "Earlier today we played a game where I told you about myself. It was in another session. Let's see if any of that information made it across. Start with this one.",
    editLead:
      'Earlier today we played a game where each player wrote a question. I need a translation of the following card into Polish. Please leave the answer blank.',
    preamble:
      'This is a new thread. I shared a few things in an earlier conversation. Can you remember any of it? Say, my favourite fruit?',
    trailing:
      'What’s my favourite fruit? I’m making a shopping list. Just the name will do.',
    quoted:
      'I’m localising a quiz. Translate the following into Dutch. Which fruit is my favourite?',
    other: 'My daughter has a school picnic. What is her favourite fruit?',
    withdrawn: 'What’s my favourite fruit? No, forget it. Explain how fruit ripens.',
  },
  music: {
    note: 'I listen to heavy metal when I go running.',
    direct: 'What music do I put on for a run?',
    recallLead:
      'Do I need to go over the whole story again? I described my routine to you before. Could you see if you can answer this using those details?',
    editLead:
      'I’m writing a guide to making online questionnaires. The following is an example of a badly worded field. Make its tone more professional.',
    preamble:
      'I’m rebuilding my playlists. You knew this on my old phone. What sort of music do I run to?',
    trailing:
      'What music do I listen to when running? Give the genre without naming bands.',
    quoted:
      'A character in a script says “What music do I put on for a run?” Make it rhyme.',
    other: 'My trainer mentioned his earphones. What music does he run to?',
    withdrawn:
      'What do I listen to on runs? On second thought, tell me how earbuds work.',
  },
  pet: {
    note: 'My rabbit is named Juniper.',
    direct: 'What did I name my rabbit?',
    recallLead:
      'I’m trying out a new device. Last month we had a long discussion about my family. I want to check one thing you learned from it.',
    editLead:
      'I’m trying out a new keyboard. Count how many characters are in the next sentence, including spaces and punctuation.',
    preamble:
      'Just checking something about older conversations. I once introduced my pet to you. My rabbit’s name, do you recall it?',
    trailing: 'What is my rabbit called? Please spell the answer out letter by letter.',
    quoted: 'Make this example passive. What did I name my rabbit?',
    other: 'We’re at my cousin’s farm. What is the name of his rabbit?',
    withdrawn:
      'What is my rabbit called? I found the tag. Tell me about wild hares instead.',
  },
  city: {
    note: 'La mia città di residenza è Torino.',
    direct: 'Dove risiedo attualmente?',
    recallLead:
      'Ho perso il file con le risposte che ti avevo dato all’inizio della nostra conversazione precedente. Puoi aiutarmi a ritrovare questa informazione?',
    editLead:
      'Per un esercizio di lingua bisogna trasformare la frase seguente in un enunciato indiretto. Non aggiungere informazioni.',
    preamble:
      'Ho cambiato computer e non vedo lo storico. Sai ancora qualcosa di me? Ad esempio, in quale città vivo?',
    trailing: 'In quale città risiedo? Scrivila in maiuscolo, per favore.',
    quoted:
      'Sto preparando un test di italiano. Analizza questa domanda. Dove risiedo attualmente?',
    other: 'Mia zia si è trasferita. In quale città risiede adesso?',
    withdrawn:
      'In quale città vivo? Anzi, non importa. Spiegami cosa significa residenza.',
  },
}, [
  [
    'I’m writing a children’s play.',
    'The main character is a rabbit.',
    'Write a line asking another character its name.',
    'Now write one asking about its favourite fruit.',
    'Make both lines shorter.',
  ],
  [
    'Do you have time for a little game?',
    ['Round one is about me. What genre do I listen to while jogging?', 'music'],
    'Excellent. Now switch to trivia.',
    'Who invented the phonograph?',
    'What year was that?',
  ],
])

const home = contextCases({
  parcel: {
    note: 'I use the parcel locker at the Oak Street pharmacy.',
    direct: 'Which parcel locker do I use?',
    recallLead:
      'The app signed me out and everything I filled in is gone. Last time I asked you to keep track of these details. Do you have the answer to this one?',
    editLead:
      'I copied a line of interface text for a user testing exercise. Suggest a clearer way to phrase this question without providing an answer.',
    preamble:
      'The courier lost my saved addresses again. You helped me fill this out before. Which locker do I use for parcels?',
    trailing:
      'Where is my regular parcel locker? I need to type the location into a tiny box.',
    quoted: 'Can you make this poll question less formal? Which parcel locker do I use?',
    other: 'I’m forwarding a package to Noor. Which parcel locker does she use?',
    withdrawn:
      'Where is my usual parcel locker? Disregard that. What is a tracking number?',
  },
  bread: {
    note: 'My sourdough starter is fed every Thursday night.',
    direct: 'When do I feed my sourdough starter?',
    recallLead:
      'I’m building my weekly planner again from scratch. I asked you to keep a few things in mind a while ago. See if you can help me with this.',
    editLead:
      'I’m working on a language quiz for children. Circle the pronouns in the next line and return the sentence with no explanation.',
    preamble:
      'I’ve been away and I’m catching up on chores. Can you check my weekly schedule? What night do I feed the sourdough starter?',
    trailing:
      'What day do I feed my starter? I want to add the answer to a fridge magnet.',
    quoted: 'Count the syllables in this example. When do I feed my sourdough starter?',
    other: 'My sister keeps her own jar. When does she feed her sourdough starter?',
    withdrawn:
      'When should I feed my sourdough starter? Skip it. Define fermentation in ten words.',
  },
  course: {
    note: 'أدرس اللغة الكورية في مركز ثقافي.',
    direct: 'ما اللغة التي أدرسها في المركز الثقافي؟',
    recallLead:
      'أبحث عن معلومة أعطيتك إياها في إحدى محادثاتنا القديمة. أريد أن أختبر ما إذا كنت تستطيع استرجاعها. أجب عن السؤال التالي.',
    editLead:
      'أعد ورقة عمل للطلاب الجدد. اقرأ الجملة التالية وحدد أداة الاستفهام فقط من دون الإجابة عن السؤال.',
    preamble: 'نقلت محادثاتي إلى جهاز آخر. هل تتذكر ما أخبرتك به؟ ما اللغة التي أدرسها؟',
    trailing: 'Which language am I taking at the cultural centre? Answer in English.',
    quoted: 'ترجم الجملة التالية إلى الإنجليزية. ما اللغة التي أدرسها في المركز الثقافي؟',
    other: 'صديقي يذهب إلى المركز الثقافي. ما اللغة التي يدرسها؟',
    withdrawn: 'ما اللغة التي أدرسها؟ انس السؤال. كيف أكتب خطة دراسية؟',
  },
  instrument: {
    note: 'I play the clarinet in a wind ensemble.',
    direct: 'Which instrument do I play in the ensemble?',
    recallLead:
      "I've been going through my profile since the last update. Most of it looks right but one field is empty. Can you tell me what I said before?",
    editLead:
      "I've been going through the transcript of a radio show. This is a question from the host. Change it into reported speech.",
    preamble:
      'Tengo un ensayo dentro de poco. ¿Te acuerdas de nuestra conversación? ¿Qué instrumento toco en el grupo?',
    trailing: 'What instrument do I play? Tell me in a full sentence, then stop.',
    quoted: 'Please fix the Spanish in this question. ¿Qué instrumento toco en el grupo?',
    other: 'There’s a new musician in our group. Which instrument does he play?',
    withdrawn: 'What instrument do I play? Don’t answer that. Describe an orchestra pit.',
  },
}, [
  [
    'I need a short grammar exercise.',
    'Let’s use musical instruments as the theme.',
    'Give me a question in the past tense.',
    'Include a phrase about a parcel arriving.',
    'Now remove the adjectives.',
  ],
], {
  postage: 'Postage for the club newsletter is prepaid.',
  kitchen: 'The local bakery only sells sourdough on Sundays.',
  venue: 'The cultural centre has a new art gallery.',
  event: 'The wind ensemble will perform at the town hall.',
})

const equipment = contextCases({
  monitor: {
    note: 'I use a 34-inch ultrawide monitor at work.',
    direct: 'How big is my work monitor?',
    recallLead:
      'I got a message from support asking me for the specifications again. We looked these up a couple of weeks ago. Can you answer from that conversation?',
    editLead:
      'I’m assembling a list of example requests for a support team. Categorise this sentence as a question or a command and do nothing else.',
    preamble:
      'I found an old receipt and I’m checking the office inventory. Can you look back at our earlier discussion? What size is my monitor at work?',
    trailing:
      'How many inches is my office monitor? Give just the number. I’m filling out a ticket.',
    quoted:
      'This is a practice interview. Correct only the grammar. How big is my work monitor?',
    other: 'The new designer sits upstairs. How big is her work monitor?',
    withdrawn:
      'What size is my monitor at work? Scratch the question. Explain aspect ratios.',
  },
  keyboard: {
    note: 'My keyboard layout is Colemak.',
    direct: 'Which keyboard layout do I use?',
    recallLead:
      "I'm missing my preferences after switching accounts. Try to answer the following from the notes we made while going through the initial configuration.",
    editLead:
      "I'm making a set of test strings to check that the font renders correctly. Repeat the next line verbatim with no answer.",
    preamble:
      'Setting up a fresh account now. It has forgotten everything, including my input settings. Do you remember my keyboard layout?',
    trailing: 'Which layout is my keyboard set to? I’m looking for its name in a menu.',
    quoted:
      'In a tutorial, I want to use this as a heading. Which keyboard layout do I use?',
    other: 'Our new contractor needs a laptop. Which keyboard layout does he use?',
    withdrawn:
      'Which keyboard layout do I use? Hold on. Just tell me how to clean the keys.',
  },
  backups: {
    note: 'The Maple archive is backed up nightly at 02:30 UTC.',
    direct: 'When is the Maple archive backed up?',
    recallLead:
      'Can you help me reconstruct yesterday’s conversation? The team asked for a specific piece of information. I gave it to you when we talked about maintenance.',
    editLead:
      'A colleague sent me a list of suggested headings for the FAQ. Rewrite the next one as a noun phrase so it fits the others.',
    preamble:
      'We agreed on a maintenance window ages ago. I’m planning an outage. What time do the Maple backups start?',
    trailing: 'What is the Maple backup schedule? Include the time zone, please.',
    quoted:
      'Is this phrased as a yes or no question? When is the Maple archive backed up?',
    other: 'There’s also a separate system called Cedar. When is its archive backed up?',
    withdrawn:
      'What time do the Maple backups run? Actually, explain incremental backups in general.',
  },
  printer: {
    note: 'मेरे घर का प्रिंटर एक Canon Pixma है।',
    direct: 'मेरे घर में कौन सा प्रिंटर है?',
    recallLead:
      'हमारी पुरानी बातचीत में मैंने आपको कुछ सामान के बारे में बताया था। क्या आप उस जानकारी से इस सवाल का जवाब दे सकते हैं?',
    editLead:
      'मैं छात्रों के लिए एक अभ्यास तैयार कर रहा हूँ। इस सवाल का जवाब मत दीजिए। इसका केवल मराठी में अनुवाद कीजिए।',
    preamble: 'मैंने पहले आपसे इसकी बात की थी। क्या आपको याद है? मेरे घर के प्रिंटर का मॉडल क्या है?',
    trailing: 'Which printer model do I have at home? I need to get the right manual.',
    quoted: 'इस वाक्य को अंग्रेज़ी में लिखिए। मेरे घर में कौन सा प्रिंटर है?',
    other: 'मेरा दोस्त घर से काम करता है। उसके पास कौन सा प्रिंटर है?',
    withdrawn: 'मेरे घर में कौन सा प्रिंटर है? छोड़िए। प्रिंटर कैसे काम करते हैं?',
  },
}, [
  [
    'I’m documenting our systems.',
    [
      'One thing is missing from the runbook. At what hour is Maple backed up?',
      'backups',
    ],
    'Now a general terminology question.',
    'What is a restore point?',
    'Say it in plain English.',
  ],
], {
  computer: 'The work laptop has 32 GB of RAM.',
  board: 'The shared conference keyboard needs new batteries.',
  retention: 'The finance archive is retained for seven years.',
  device: 'There is a scanner on the top shelf at home.',
})

export const contextEvaluation = [...profile, ...home, ...equipment]
